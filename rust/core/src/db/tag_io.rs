//! Tag export and import.
//!
//! Export lists every song that has at least one tag (from `song_tags` only,
//! playlists are never included). Import matches entries to songs by exact
//! path first, then by case-insensitive title + artist with a duration
//! tolerance (unique matches only), and only ever adds tags. A song without a
//! file (a server's, an add-on's) is written with an empty path and its album.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use anyhow::{anyhow, Result};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::queries::chrono_now;
use crate::scanner::artists::cut;

pub const FORMAT: &str = "aurora-tags";
pub const VERSION: i64 = 1;
/// Max |duration difference| in seconds for the title+artist fallback match.
const DURATION_TOLERANCE_S: f64 = 2.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagEntry {
    pub path: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    /// Written for a song without a file only, to find it again by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(default)]
    pub duration: Option<serde_json::Number>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagDocument {
    pub format: String,
    pub version: i64,
    #[serde(default)]
    pub exported_at: String,
    pub songs: Vec<TagEntry>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct MatchedBy {
    pub path: usize,
    pub title_artist_duration: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Unmatched {
    pub path: String,
    pub title: String,
    pub artist: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportSummary {
    pub adds: usize,
    pub already_present: usize,
    pub unmatched: Vec<Unmatched>,
    pub new_tags: Vec<String>,
    pub matched_by: MatchedBy,
}

/// Build the export document (songs sorted by path, tags sorted).
pub fn export_tags(conn: &Connection) -> Result<TagDocument> {
    let mut stmt = conn.prepare(
        "SELECT s.file_path, s.title, s.artist, s.duration, t.name, s.id, COALESCE(s.album_tag, s.album) \
         FROM song_tags st \
         JOIN songs s ON s.id = st.song_id \
         JOIN tags t ON t.id = st.tag_id \
         WHERE s.source <> 'server:0' \
         ORDER BY s.file_path, s.id, t.name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, Option<String>>(0)?.unwrap_or_default(),
            r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            r.get::<_, Option<String>>(2)?.unwrap_or_default(),
            r.get::<_, Option<f64>>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, i64>(5)?,
            r.get::<_, Option<String>>(6)?,
        ))
    })?;
    let mut songs: Vec<TagEntry> = Vec::new();
    // two songs without a file can share title and artist
    let mut last: Option<i64> = None;
    for row in rows {
        let (path, title, artist, duration, tag, id, album) = row?;
        if last == Some(id) {
            if let Some(e) = songs.last_mut() {
                e.tags.push(tag);
            }
        } else {
            let duration = duration.and_then(|d| {
                if d.fract() == 0.0 {
                    Some(serde_json::Number::from(d as i64))
                } else {
                    serde_json::Number::from_f64(d)
                }
            });
            let album = album.filter(|a| path.is_empty() && !a.is_empty());
            songs.push(TagEntry { path, title, artist, album, duration, tags: vec![tag] });
            last = Some(id);
        }
    }
    for e in &mut songs {
        e.tags.sort();
        e.tags.dedup();
    }
    Ok(TagDocument {
        format: FORMAT.to_string(),
        version: VERSION,
        exported_at: chrono_now(),
        songs,
    })
}

/// Err with a user-facing message when the document is not ours.
pub fn validate(doc: &TagDocument) -> Result<()> {
    if doc.format != FORMAT {
        return Err(anyhow!(
            "Unsupported format \"{}\": expected \"{}\"",
            doc.format,
            FORMAT
        ));
    }
    if doc.version != VERSION {
        return Err(anyhow!(
            "Unsupported version {}: this Aurora reads version {}",
            doc.version,
            VERSION
        ));
    }
    Ok(())
}

struct Row {
    id: i64,
    album: String,
    duration: Option<f64>,
    has_file: bool,
}

/// Up to 2.3 a document named the first artist of a song only.
fn first_name(artist: &str) -> String {
    cut(artist).first().map(|name| name.to_lowercase()).unwrap_or_default()
}

/// The library's songs by path, and by title and first artist for finding one again without it.
pub(super) struct Library {
    pub(super) by_path: HashMap<String, i64>,
    by_name: HashMap<(String, String), Vec<Row>>,
}

impl Library {
    pub(super) fn read(conn: &Connection) -> Result<Self> {
        let mut library = Library { by_path: HashMap::new(), by_name: HashMap::new() };
        let mut stmt = conn.prepare(
            "SELECT id, file_path, title, artist, duration, COALESCE(album_tag, album) FROM songs \
             WHERE source <> 'server:0' AND missing_since IS NOT 'heard' ORDER BY id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<String>>(1)?.filter(|p| !p.is_empty()),
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<f64>>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?;
        for row in rows {
            let (id, path, title, artist, duration, album) = row?;
            let has_file = path.is_some();
            if let Some(p) = path {
                library.by_path.insert(p, id);
            }
            library
                .by_name
                .entry((title.unwrap_or_default().to_lowercase(), first_name(&artist.unwrap_or_default())))
                .or_default()
                .push(Row { id, album: album.unwrap_or_default().to_lowercase(), duration, has_file });
        }
        Ok(library)
    }

    /// Every song of this title and first artist, of a duration close to it and on this album where one is named.
    /// Where the song had a file, or had none, those of the same sort are taken before the others.
    pub(super) fn find(&self, title: &str, artist: &str, album: Option<&str>, duration: Option<f64>, had_file: bool) -> Vec<i64> {
        let album = album.map(str::to_lowercase);
        let Some(named) = self.by_name.get(&(title.to_lowercase(), first_name(artist))) else {
            return Vec::new();
        };
        let close: Vec<&Row> = named
            .iter()
            .filter(|c| album.as_ref().is_none_or(|a| *a == c.album))
            .filter(|c| match (c.duration, duration) {
                (Some(a), Some(b)) => (a - b).abs() <= DURATION_TOLERANCE_S,
                _ => true,
            })
            .collect();
        let same_sort = close.iter().any(|c| c.has_file == had_file);
        close.iter().filter(|c| !same_sort || c.has_file == had_file).map(|c| c.id).collect()
    }
}

struct Plan {
    summary: ImportSummary,
    /// (song_id, tag name) pairs to insert.
    pairs: Vec<(i64, String)>,
}

fn plan(conn: &Connection, doc: &TagDocument) -> Result<Plan> {
    validate(doc)?;

    let library = Library::read(conn)?;

    let mut existing_tags: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn.prepare("SELECT name FROM tags")?;
        for r in stmt.query_map([], |r| r.get::<_, String>(0))? {
            existing_tags.insert(r?);
        }
    }
    let mut existing_links: HashSet<(i64, String)> = HashSet::new();
    {
        let mut stmt = conn.prepare(
            "SELECT st.song_id, t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id",
        )?;
        for r in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            existing_links.insert(r?);
        }
    }

    let mut matched_by = MatchedBy::default();
    let mut unmatched = Vec::new();
    let mut wanted: BTreeMap<i64, BTreeSet<String>> = BTreeMap::new();

    for entry in &doc.songs {
        let id = if let Some(&id) = library.by_path.get(&entry.path) {
            matched_by.path += 1;
            Some(id)
        } else {
            let duration = entry.duration.as_ref().and_then(|n| n.as_f64());
            let had_file = !entry.path.is_empty();
            let found = library.find(&entry.title, &entry.artist, entry.album.as_deref(), duration, had_file);
            if let [only] = found[..] {
                matched_by.title_artist_duration += 1;
                Some(only)
            } else {
                None
            }
        };
        match id {
            Some(id) => {
                wanted.entry(id).or_default().extend(super::queries::tag_names(conn, &entry.tags)?);
            }
            None => unmatched.push(Unmatched {
                path: entry.path.clone(),
                title: entry.title.clone(),
                artist: entry.artist.clone(),
            }),
        }
    }

    let mut pairs = Vec::new();
    let mut already_present = 0;
    let mut new_tags: BTreeSet<String> = BTreeSet::new();
    for (id, tags) in wanted {
        for t in tags {
            if existing_links.contains(&(id, t.clone())) {
                already_present += 1;
            } else {
                if !existing_tags.contains(&t) {
                    new_tags.insert(t.clone());
                }
                pairs.push((id, t));
            }
        }
    }

    Ok(Plan {
        summary: ImportSummary {
            adds: pairs.len(),
            already_present,
            unmatched,
            new_tags: new_tags.into_iter().collect(),
            matched_by,
        },
        pairs,
    })
}

/// Preview what an import would do, without writing.
pub fn preview_import(conn: &Connection, doc: &TagDocument) -> Result<ImportSummary> {
    Ok(plan(conn, doc)?.summary)
}

/// Apply the import in one transaction. Only creates tags and adds links.
pub fn apply_import(conn: &Connection, doc: &TagDocument) -> Result<ImportSummary> {
    let Plan { summary, pairs } = plan(conn, doc)?;
    let tx = crate::db::write_tx(conn)?;
    let now = chrono_now();
    for name in &summary.new_tags {
        conn.execute(
            "INSERT OR IGNORE INTO tags (name, created_at) VALUES (?1, ?2)",
            rusqlite::params![name, now],
        )?;
    }
    for (song_id, name) in &pairs {
        conn.execute(
            "INSERT OR IGNORE INTO song_tags (song_id, tag_id) \
             SELECT ?1, id FROM tags WHERE name = ?2",
            rusqlite::params![song_id, name],
        )?;
    }
    tx.commit()?;
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_memory;

    fn song(conn: &Connection, id: i64, title: &str, artist: &str, dur: Option<i64>, path: &str) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, \
             source, created_at, updated_at) \
             VALUES (?1,?2,?3,'Al',?4,?5,'mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            rusqlite::params![id, title, artist, dur, path],
        )
        .unwrap();
    }

    fn tag(conn: &Connection, id: i64, names: &[&str]) {
        let n: Vec<String> = names.iter().map(|s| s.to_string()).collect();
        assert!(super::super::queries::assign_tags(conn, id, &n).unwrap());
    }

    fn links(conn: &Connection) -> Vec<(i64, String)> {
        let mut s = conn
            .prepare("SELECT st.song_id, t.name FROM song_tags st JOIN tags t ON t.id=st.tag_id ORDER BY 1,2")
            .unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    fn doc(entries: Vec<TagEntry>) -> TagDocument {
        TagDocument { format: FORMAT.into(), version: 1, exported_at: String::new(), songs: entries }
    }

    fn entry(path: &str, title: &str, artist: &str, dur: Option<f64>, tags: &[&str]) -> TagEntry {
        TagEntry {
            album: None,
            path: path.into(),
            title: title.into(),
            artist: artist.into(),
            duration: dur.and_then(serde_json::Number::from_f64),
            tags: tags.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn export_sorted_only_tagged_and_ignores_playlists() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "B", "X", Some(100), "/m/b.mp3");
        song(&conn, 2, "A", "X", Some(100), "/m/a.mp3");
        song(&conn, 3, "C", "X", Some(100), "/m/c.mp3");
        tag(&conn, 1, &["rock", "chill"]);
        tag(&conn, 2, &["jazz"]);
        conn.execute(
            "INSERT INTO playlists (name, created_at, updated_at) VALUES ('Mix','x','x')",
            [],
        )
        .unwrap();
        let d = export_tags(&conn).unwrap();
        assert_eq!(d.format, "aurora-tags");
        assert_eq!(d.version, 1);
        let paths: Vec<_> = d.songs.iter().map(|s| s.path.as_str()).collect();
        assert_eq!(paths, ["/m/a.mp3", "/m/b.mp3"]);
        assert_eq!(d.songs[1].tags, ["chill", "rock"]);
        assert!(!serde_json::to_string(&d).unwrap().contains("Mix"));
    }

    #[test]
    fn round_trip_restores_identical_links() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "A", "X", Some(100), "/m/a.mp3");
        song(&conn, 2, "B", "X", Some(100), "/m/b.mp3");
        tag(&conn, 1, &["rock", "chill"]);
        tag(&conn, 2, &["rock"]);
        let before = links(&conn);
        let exported = export_tags(&conn).unwrap();
        conn.execute("DELETE FROM song_tags", []).unwrap();
        let s = apply_import(&conn, &exported).unwrap();
        assert_eq!(s.adds, 3);
        assert_eq!(links(&conn), before);
        assert_eq!(export_tags(&conn).unwrap().songs.len(), exported.songs.len());
    }

    #[test]
    fn path_match_and_new_tags_and_dry_run_does_not_write() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "A", "X", Some(100), "/m/a.mp3");
        tag(&conn, 1, &["rock"]);
        let d = doc(vec![entry("/m/a.mp3", "zzz", "zzz", None, &["Rock", " Brand New "])]);
        let s = preview_import(&conn, &d).unwrap();
        assert_eq!((s.adds, s.already_present), (1, 1));
        assert_eq!(s.new_tags, ["brand new"]);
        assert_eq!(s.matched_by, MatchedBy { path: 1, title_artist_duration: 0 });
        assert_eq!(links(&conn), vec![(1, "rock".to_string())]);
        let tags: i64 = conn.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0)).unwrap();
        assert_eq!(tags, 1);
    }

    #[test]
    fn a_comma_ends_a_tag_unless_the_library_has_it_so() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "A", "X", Some(100), "/m/a.mp3");
        conn.execute("INSERT INTO tags (name, created_at) VALUES ('road, trip', 'then')", []).unwrap();
        let s = apply_import(&conn, &doc(vec![entry("/m/a.mp3", "A", "X", None, &["a, B,", "b", "Road, Trip"])])).unwrap();
        assert_eq!((s.adds, s.new_tags), (3, vec!["a".to_string(), "b".to_string()]));
        assert_eq!(links(&conn), ["a", "b", "road, trip"].map(|t| (1, t.to_string())));
        // its own file changes nothing
        let s = apply_import(&conn, &export_tags(&conn).unwrap()).unwrap();
        assert_eq!((s.adds, s.already_present), (0, 3));
    }

    #[test]
    fn a_document_of_2_3_named_the_first_artist_only() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "Low Tide", "AC/DC", Some(100), "/new/a.mp3");
        song(&conn, 2, "High Tide", "Ava & Ben", Some(100), "/new/b.mp3");
        let d = doc(vec![
            entry("/old/a.mp3", "Low Tide", "AC", Some(100.0), &["x"]),
            entry("/old/b.mp3", "High Tide", "Ava", Some(100.0), &["x"]),
        ]);
        assert_eq!(apply_import(&conn, &d).unwrap().adds, 2);
    }

    #[test]
    fn fallback_match_case_insensitive_within_two_seconds() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "Hello World", "Åsa", Some(100), "/new/a.mp3");
        let d = doc(vec![
            entry("/old/a.mp3", "hello world", "åSA", Some(102.0), &["x"]),
            entry("/old/b.mp3", "hello world", "åsa", Some(103.0), &["y"]),
        ]);
        let s = apply_import(&conn, &d).unwrap();
        assert_eq!(s.matched_by, MatchedBy { path: 0, title_artist_duration: 1 });
        assert_eq!(s.adds, 1);
        assert_eq!(s.unmatched.len(), 1);
        assert_eq!(s.unmatched[0].path, "/old/b.mp3");
        assert_eq!(links(&conn), vec![(1, "x".to_string())]);
    }

    #[test]
    fn ambiguous_fallback_is_unmatched() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "Same", "X", Some(100), "/a/1.mp3");
        song(&conn, 2, "Same", "X", Some(101), "/b/2.mp3");
        let d = doc(vec![entry("/gone.mp3", "Same", "X", Some(100.0), &["t"])]);
        let s = preview_import(&conn, &d).unwrap();
        assert_eq!(s.adds, 0);
        assert_eq!(s.unmatched.len(), 1);
        assert!(s.new_tags.is_empty());
    }

    #[test]
    fn unmatched_is_reported_and_second_import_is_idempotent() {
        let conn = open_memory().unwrap();
        song(&conn, 1, "A", "X", Some(100), "/m/a.mp3");
        let d = doc(vec![
            entry("/m/a.mp3", "A", "X", Some(100.0), &["one", "two"]),
            entry("/nowhere.mp3", "Q", "R", Some(10.0), &["three"]),
        ]);
        let s1 = apply_import(&conn, &d).unwrap();
        assert_eq!((s1.adds, s1.already_present, s1.unmatched.len()), (2, 0, 1));
        let s2 = apply_import(&conn, &d).unwrap();
        assert_eq!((s2.adds, s2.already_present), (0, 2));
        assert!(s2.new_tags.is_empty());
        assert_eq!(links(&conn).len(), 2);
    }

    #[test]
    fn rejects_bad_format_and_version() {
        let conn = open_memory().unwrap();
        let mut d = doc(vec![]);
        d.format = "other".into();
        assert!(preview_import(&conn, &d).unwrap_err().to_string().contains("format"));
        let mut d = doc(vec![]);
        d.version = 2;
        assert!(apply_import(&conn, &d).unwrap_err().to_string().contains("version"));
    }
}
