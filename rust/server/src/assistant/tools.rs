//! What an assistant may ask for: this list and nothing more. Answers are put
//! together field by field, so no path, setting or sign-in can ride along.
//! Titles and names come from files; they travel as data, cut to a length.

use std::collections::HashSet;
use std::path::Path;

use aurora_core::db::queries::{self, FilterPage, PlaylistError};
use aurora_core::db::tag_tidy;
use aurora_core::rusqlite::Connection;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::Visit;
use crate::AppState;

/// Lists come this many at a time.
const PAGE: usize = 50;
/// Songs or tags one call may name.
const MOST_SONGS: usize = 500;
const MOST_TAGS: usize = 10;
const LONGEST_NAME: usize = 200;
const LONGEST_WORDS: usize = 20_000;

type Answer = Result<Value, String>;

pub(super) async fn run(state: &AppState, door: &Visit<'_>, tool: &str, args: Value) -> Answer {
    door.still()?;
    match tool {
        "now_playing" => now_playing(state, door, read(args)?).await,
        "search_songs" => search(&*door.library(state).await?, read(args)?),
        "play" => play(state, door, read(args)?).await,
        "queue_songs" => queue(state, door, read(args)?).await,
        "control" => control(door, read(args)?).await,
        "list_playlists" => playlists(&*door.library(state).await?, read(args)?),
        "make_playlist" => make_playlist(state, door, read(args)?).await,
        "make_smart_playlist" => make_smart_playlist(state, door, read(args)?).await,
        "add_to_playlist" => add_to_playlist(state, door, read(args)?).await,
        "list_tags" => tags(&*door.library(state).await?, read(args)?),
        "tag_songs" => tag_songs(state, door, read(args)?).await,
        "untag_songs" => untag_songs(state, door, read(args)?).await,
        "lyrics" => lyrics(state, door, read(args)?).await,
        _ => Err("Aurora has no such tool".into()),
    }
}

/// The arguments, or serde's word on what is wrong with them: it speaks only of
/// what the assistant itself sent.
fn read<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    let args = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(args).map_err(|e| format!("Wrong arguments: {e}"))
}

/// An error of the library's own may name a file: it goes to the log only.
fn broken(e: impl std::fmt::Display) -> String {
    eprintln!("assistant: {e}");
    "Aurora could not do that".into()
}

fn cut(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

fn text(value: &Value) -> Value {
    value.as_str().map_or(Value::Null, |s| cut(s, LONGEST_NAME).into())
}

fn song(of: &Value) -> Value {
    let tags: Vec<Value> = of["tags"].as_array().into_iter().flatten().take(30).map(text).collect();
    let mut song = json!({"id": of["id"], "title": text(&of["title"]), "artist": text(&of["artist"]),
        "album": text(&of["album"]), "seconds": of["duration"], "tags": tags});
    for (name, value) in [("year", of["year"].clone()), ("genre", text(&of["genre"])), ("plays", of["play_count"].clone())] {
        if !value.is_null() && value != "" {
            song[name] = value;
        }
    }
    song
}

fn page(all: &[Value], offset: usize) -> Vec<Value> {
    all.iter().skip(offset).take(PAGE).cloned().collect()
}

fn ids_of(songs: &[Value]) -> Vec<i64> {
    songs.iter().filter_map(|s| s["id"].as_i64()).collect()
}

/// Every one of `ids` is a song, or none of it is done.
fn known(conn: &Connection, ids: &[i64]) -> Result<(), String> {
    if ids.is_empty() || ids.len() > MOST_SONGS {
        return Err(format!("Name between 1 and {MOST_SONGS} songs"));
    }
    let found = ids_of(&queries::get_songs_by_ids(conn, ids).map_err(broken)?);
    match ids.iter().find(|id| !found.contains(id)) {
        Some(id) => Err(format!("There is no song with the id {id}")),
        None => Ok(()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Offset {
    #[serde(default)]
    offset: usize,
}

async fn now_playing(state: &AppState, door: &Visit<'_>, args: Offset) -> Answer {
    let now = door.playing()?;
    let conn = door.library(state).await?;
    let songs = |ids: &[i64]| -> Result<Vec<Value>, String> {
        Ok(queries::get_songs_by_ids(&conn, ids).map_err(broken)?.iter().map(song).collect())
    };
    let current = songs(now.song.as_slice())?.pop();
    let part: Vec<i64> = now.queue.iter().skip(args.offset).take(PAGE).copied().collect();
    Ok(json!({
        "song": current, "playing": now.playing, "position_seconds": now.position.round() as i64,
        "duration_seconds": now.duration.round() as i64, "volume": (now.volume * 100.0).round() as i64,
        "repeat": now.repeat, "shuffle": now.shuffle,
        "queue": {"total": now.queue.len(), "current_index": now.index, "offset": args.offset, "songs": songs(&part)?},
    }))
}

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Language {
    #[default]
    Text,
    Filter,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    query: String,
    #[serde(default)]
    language: Language,
    #[serde(default)]
    offset: usize,
}

/// A mistake in a typed filter is the caller's to read; anything else is not.
fn filter_failed(e: anyhow::Error) -> String {
    match e.downcast_ref::<aurora_core::filter::FilterError>() {
        Some(wrong) => wrong.to_string(),
        None => broken(e),
    }
}

fn search(conn: &Connection, args: Search) -> Answer {
    let offset = i64::try_from(args.offset).unwrap_or(i64::MAX);
    let (songs, total) = if args.language == Language::Filter {
        let part = FilterPage { limit: PAGE as i64, offset, sort: "title", order: "asc" };
        let (found, total) = queries::filter_songs_page(conn, &args.query, &part).map_err(filter_failed)?;
        // a filter counts the names of playlists as tags: read as they are, the songs have their own only
        (queries::get_songs_by_ids(conn, &ids_of(&found)).map_err(broken)?, total)
    } else {
        queries::list_songs(conn, Some(&args.query), None, queries::BEST_FIRST, "asc", PAGE as i64, offset).map_err(broken)?
    };
    Ok(json!({"total": total, "offset": args.offset, "songs": songs.iter().map(song).collect::<Vec<_>>()}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Play {
    song_ids: Option<Vec<i64>>,
    album: Option<String>,
    /// whose album, where two have one name
    artist: Option<String>,
    playlist_id: Option<i64>,
    smart_playlist_id: Option<i64>,
    filter: Option<String>,
    #[serde(default)]
    shuffle: bool,
}

/// What the window is to play: songs by id, or a list it opens itself so that
/// the list's own fades and trims go with it.
fn chosen(conn: &Connection, args: Play) -> Answer {
    const ONE: &str = "Give one of song_ids, album, playlist_id, smart_playlist_id or filter";
    if args.artist.is_some() && args.album.is_none() {
        return Err("artist goes with album".into());
    }
    let ids = match (args.song_ids, args.album, args.playlist_id, args.smart_playlist_id, args.filter) {
        (Some(ids), None, None, None, None) => {
            known(conn, &ids)?;
            ids
        }
        (None, Some(album), None, None, None) => {
            ids_of(&queries::get_album_songs(conn, &album, args.artist.as_deref()).map_err(broken)?.1)
        }
        (None, None, None, None, Some(filter)) => ids_of(&queries::filter_songs(conn, &filter).map_err(filter_failed)?),
        (None, None, Some(id), None, None) => {
            let found = queries::get_playlist(conn, id).map_err(broken)?.ok_or("There is no such playlist")?;
            if found["song_count"] == 0 {
                return Err("There are no songs to play".into());
            }
            return Ok(json!({"playlist": id}));
        }
        (None, None, None, Some(id), None) => {
            queries::get_smart_playlist(conn, id).map_err(broken)?.ok_or("There is no such smart playlist")?;
            return Ok(json!({"smart": id}));
        }
        _ => return Err(ONE.into()),
    };
    if ids.is_empty() {
        return Err("There are no songs to play".into());
    }
    Ok(json!({"ids": ids}))
}

async fn play(state: &AppState, door: &Visit<'_>, args: Play) -> Answer {
    let shuffle = args.shuffle;
    let mut command = chosen(&*door.library(state).await?, args)?;
    command["do"] = "play".into();
    command["shuffle"] = shuffle.into();
    door.command(command).await?;
    Ok(json!({"started": true}))
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Where {
    Next,
    End,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Queue {
    song_ids: Vec<i64>,
    #[serde(rename = "where")]
    place: Where,
}

async fn queue(state: &AppState, door: &Visit<'_>, args: Queue) -> Answer {
    known(&*door.library(state).await?, &args.song_ids)?;
    door.command(json!({"do": "queue", "ids": args.song_ids, "where": args.place})).await?;
    Ok(json!({"queued": args.song_ids.len()}))
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Pause,
    Resume,
    Next,
    Previous,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Repeat {
    None,
    All,
    One,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Control {
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    seek_seconds: Option<f64>,
    /// 0 to 100.
    #[serde(skip_serializing_if = "Option::is_none")]
    volume: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repeat: Option<Repeat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shuffle: Option<bool>,
}

async fn control(door: &Visit<'_>, args: Control) -> Answer {
    if args.volume.is_some_and(|v| v > 100) || args.seek_seconds.is_some_and(|s| s < 0.0) {
        return Err("Volume is 0 to 100, and seek_seconds is not below 0".into());
    }
    let mut command = serde_json::to_value(&args).map_err(broken)?;
    if command.as_object().is_none_or(|o| o.is_empty()) {
        return Err("Say what to change".into());
    }
    command["do"] = "control".into();
    door.command(command).await?;
    Ok(json!({"done": true}))
}

fn playlists(conn: &Connection, args: Offset) -> Answer {
    let entry = |p: &Value, kind: &str| json!({"id": p["id"], "name": text(&p["name"]), "kind": kind, "songs": p["song_count"]});
    let mut all: Vec<Value> = queries::list_playlists(conn).map_err(broken)?.iter().map(|p| entry(p, "playlist")).collect();
    all.extend(queries::list_smart_playlists(conn).map_err(broken)?.iter().map(|p| entry(p, "smart")));
    Ok(json!({"total": all.len(), "offset": args.offset, "playlists": page(&all, args.offset)}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MakePlaylist {
    name: String,
    song_ids: Vec<i64>,
}

/// Add each song, in order; how many were not already there.
fn add(conn: &Connection, playlist: i64, ids: &[i64]) -> Result<usize, String> {
    match queries::add_songs_to_playlist(conn, playlist, ids) {
        Ok(done) => Ok(done.added),
        Err(PlaylistError::NotFound) => Err("There is no such playlist".into()),
        Err(PlaylistError::IsSmart) => Err("A smart playlist fills itself".into()),
        Err(e) => Err(broken(e)),
    }
}

fn playlist_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > LONGEST_NAME {
        return Err(format!("A playlist's name has 1 to {LONGEST_NAME} characters"));
    }
    Ok(name)
}

fn not_made(e: PlaylistError) -> String {
    match e {
        PlaylistError::DuplicateName => "A playlist with that name is already there".into(),
        PlaylistError::InvalidQuery(wrong) => wrong,
        e => broken(e),
    }
}

async fn make_playlist(state: &AppState, door: &Visit<'_>, args: MakePlaylist) -> Answer {
    let name = playlist_name(&args.name)?;
    let conn = door.library(state).await?;
    known(&conn, &args.song_ids)?;
    let (id, done) = queries::create_playlist_with(&conn, name, &args.song_ids).map_err(not_made)?;
    drop(conn);
    door.tell(json!({"do": "made", "playlist": id, "name": name}));
    Ok(json!({"playlist_id": id, "added": done.added}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MakeSmartPlaylist {
    name: String,
    filter: String,
}

async fn make_smart_playlist(state: &AppState, door: &Visit<'_>, args: MakeSmartPlaylist) -> Answer {
    let name = playlist_name(&args.name)?;
    let conn = door.library(state).await?;
    let id = queries::create_smart_playlist(&conn, name, None, None, &args.filter).map_err(not_made)?;
    drop(conn);
    door.tell(json!({"do": "made", "smart": id, "name": name}));
    Ok(json!({"smart_playlist_id": id}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddToPlaylist {
    playlist_id: i64,
    song_ids: Vec<i64>,
}

async fn add_to_playlist(state: &AppState, door: &Visit<'_>, args: AddToPlaylist) -> Answer {
    let conn = door.library(state).await?;
    known(&conn, &args.song_ids)?;
    let added = add(&conn, args.playlist_id, &args.song_ids)?;
    let found = queries::get_playlist(&conn, args.playlist_id).map_err(broken)?;
    drop(conn);
    let name = found.map(|p| text(&p["name"]));
    door.tell(json!({"do": "changed", "added": added, "playlist": name}));
    Ok(json!({"added": added}))
}

fn tags(conn: &Connection, args: Offset) -> Answer {
    let (all, total) = queries::list_tags(conn).map_err(broken)?;
    let tags: Vec<Value> = page(&all, args.offset)
        .iter()
        .map(|t| json!({"name": text(&t["name"]), "songs": t["song_count"]}))
        .collect();
    Ok(json!({"total": total, "offset": args.offset, "tags": tags}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TagSongs {
    song_ids: Vec<i64>,
    tags: Vec<String>,
}

impl TagSongs {
    fn fit(&self) -> Result<(), String> {
        let fits = |t: &String| !t.trim().is_empty() && t.chars().count() <= 50;
        if self.tags.is_empty() || self.tags.len() > MOST_TAGS || !self.tags.iter().all(fits) {
            return Err(Self::wrong());
        }
        Ok(())
    }

    fn wrong() -> String {
        format!("Give 1 to {MOST_TAGS} tags of 1 to 50 characters")
    }
}

async fn tag_songs(state: &AppState, door: &Visit<'_>, args: TagSongs) -> Answer {
    args.fit()?;
    let conn = door.library(state).await?;
    known(&conn, &args.song_ids)?;
    // a comma may have made more of them, or none
    let names = queries::tag_names(&conn, &args.tags).map_err(broken)?;
    if names.is_empty() || names.len() > MOST_TAGS {
        return Err(TagSongs::wrong());
    }
    let changes = tag_tidy::tag_songs(&conn, &args.song_ids, &names).map_err(broken)?;
    drop(conn);
    door.tell(json!({"do": "tagged", "on": true, "tags": changes}));
    Ok(json!({"tagged": args.song_ids.len()}))
}

async fn untag_songs(state: &AppState, door: &Visit<'_>, args: TagSongs) -> Answer {
    args.fit()?;
    let conn = door.library(state).await?;
    known(&conn, &args.song_ids)?;
    let (all, _) = queries::list_tags(&conn).map_err(broken)?;
    let mut ids = Vec::new();
    for asked in &args.tags {
        let name = asked.to_lowercase();
        let tag = all.iter().find(|t| t["name"] == name.trim()).and_then(|t| t["id"].as_i64());
        ids.push(tag.ok_or_else(|| format!("There is no tag \"{}\"", asked.trim()))?);
    }
    let changes = tag_tidy::untag_songs(&conn, &args.song_ids, &ids).map_err(broken)?;
    drop(conn);
    let songs: HashSet<i64> = changes.iter().flat_map(|c| c.song_ids.iter().copied()).collect();
    door.tell(json!({"do": "tagged", "on": false, "tags": changes}));
    Ok(json!({"untagged": songs.len()}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lyrics {
    song_id: i64,
}

/// The words already on this computer: those kept from before, else the file's
/// own. Nothing is asked of any server.
async fn lyrics(state: &AppState, door: &Visit<'_>, args: Lyrics) -> Answer {
    use aurora_core::db::lyrics::{get_cached, song_lookup};
    use aurora_core::lyrics::lrc::SyncedLine;
    let (file, kept) = {
        let conn = door.library(state).await?;
        let song = song_lookup(&conn, args.song_id).map_err(broken)?.ok_or("There is no such song")?;
        (song.file_path, get_cached(&conn, args.song_id).map_err(broken)?)
    };
    let lines = |synced: &[SyncedLine]| synced.iter().map(|l| l.line.as_str()).collect::<Vec<_>>().join("\n");
    let kept = kept.and_then(|c| {
        let synced = c.synced.and_then(|s| serde_json::from_str::<Vec<SyncedLine>>(&s).ok());
        synced.filter(|s| !s.is_empty()).map(|s| lines(&s)).or(c.plain)
    });
    let words = match (kept, file) {
        (Some(words), _) => Some(words),
        (None, Some(file)) => tokio::task::spawn_blocking(move || {
            aurora_core::lyrics::local::resolve_local(Path::new(&file)).and_then(|(_, found)| {
                Some(lines(&found.synced)).filter(|s| !s.is_empty()).or(found.plain)
            })
        })
        .await
        .map_err(broken)?,
        (None, None) => None,
    };
    Ok(json!({"found": words.is_some(), "words": words.map(|w| cut(&w, LONGEST_WORDS))}))
}
