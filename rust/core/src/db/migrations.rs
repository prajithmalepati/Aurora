//! Schema + migration ladder. Versions 1–5 were ported 1:1 from the Python
//! backend of Aurora 1.0.0 and before (git tag `python-backend`).
//!
//! INIT_SQL creates all tables with ALL columns (the final state). It runs on
//! every open, BEFORE the ladder, so it must never reference a column that an
//! older database lacks (indexes on new columns belong in the ladder only).
//! MIGRATIONS is the forward-only ladder stamped via PRAGMA user_version.
//! A fresh DB (user_version=0) runs all migrations, catching "duplicate column"
//! errors from columns already created by INIT_SQL.
//! Migrations from version 6 on run inside one transaction together with
//! their version stamp, so a failure leaves the previous version intact.

use anyhow::Result;
use rusqlite::Connection;

/// Current schema version — derived from the migration ladder length.
pub(crate) const CURRENT_VERSION: i64 = MIGRATIONS.len() as i64;

/// INIT_SQL — creates all tables and indexes.
pub(crate) const INIT_SQL: &str = r#"
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS songs (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    title                   TEXT    NOT NULL,
    artist                  TEXT    NOT NULL,
    album                   TEXT,
    duration                INTEGER,
    file_path               TEXT    UNIQUE,
    source                  TEXT    NOT NULL DEFAULT 'manual',
    external_id             TEXT,
    created_at              TEXT    NOT NULL,
    updated_at              TEXT    NOT NULL,
    file_format             TEXT,
    album_art_path          TEXT,
    waveform_peaks          TEXT,
    dominant_color          TEXT,
    dominant_color_2        TEXT,
    bleed_thumb             BLOB,
    bleed_region_x          INTEGER,
    bleed_region_y          INTEGER,
    bleed_region_w          INTEGER,
    bleed_region_h          INTEGER,
    file_mtime              REAL,
    replaygain_track_gain   REAL,
    replaygain_track_peak   REAL,
    replaygain_album_gain   REAL,
    replaygain_album_peak   REAL,
    bitrate                 INTEGER,
    sample_rate             INTEGER,
    bit_depth               INTEGER,
    file_size               INTEGER,
    artists                 TEXT,
    featured_artists        TEXT,
    stream_url              TEXT,
    stream_url_expires_at   TEXT,
    artwork_url             TEXT,
    year                    INTEGER,
    genre                   TEXT,
    track_number            INTEGER,
    disc_number             INTEGER,
    album_artist            TEXT,
    missing_since           TEXT,
    metadata_version        INTEGER NOT NULL DEFAULT 0,
    user_edits              TEXT
);

CREATE TABLE IF NOT EXISTS playlists (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    name                TEXT    NOT NULL UNIQUE,
    color               TEXT,
    emoji               TEXT,
    image_url           TEXT,
    created_at          TEXT    NOT NULL,
    updated_at          TEXT    NOT NULL,
    crossfade_enabled   INTEGER DEFAULT NULL,
    crossfade_duration_s INTEGER DEFAULT NULL,
    dominant_color      TEXT,
    dominant_color_2    TEXT,
    folder_path         TEXT
);

CREATE TABLE IF NOT EXISTS tags (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE,
    created_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_songs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    song_id     INTEGER NOT NULL REFERENCES songs(id)     ON DELETE CASCADE,
    position    INTEGER NOT NULL DEFAULT 0,
    added_at    TEXT    NOT NULL,
    start_time_ms INTEGER NOT NULL DEFAULT 0,
    end_time_ms   INTEGER NOT NULL DEFAULT 0,
    UNIQUE(playlist_id, song_id)
);

CREATE TABLE IF NOT EXISTS song_tags (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    UNIQUE(song_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_songs_title            ON songs(title);
CREATE INDEX IF NOT EXISTS idx_songs_artist           ON songs(artist);
CREATE INDEX IF NOT EXISTS idx_songs_album            ON songs(album);
CREATE INDEX IF NOT EXISTS idx_songs_created_at       ON songs(created_at);
CREATE INDEX IF NOT EXISTS idx_songs_source           ON songs(source);
CREATE INDEX IF NOT EXISTS idx_tags_name              ON tags(name);
CREATE INDEX IF NOT EXISTS idx_playlist_songs_playlist ON playlist_songs(playlist_id);
CREATE INDEX IF NOT EXISTS idx_playlist_songs_song     ON playlist_songs(song_id);
CREATE INDEX IF NOT EXISTS idx_song_tags_song          ON song_tags(song_id);
CREATE INDEX IF NOT EXISTS idx_song_tags_tag           ON song_tags(tag_id);
CREATE INDEX IF NOT EXISTS idx_songs_title_artist      ON songs(title, artist);

CREATE TABLE IF NOT EXISTS watched_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_path TEXT NOT NULL UNIQUE,
    is_active INTEGER DEFAULT 1,
    last_scan_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    folder_playlists INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS addons (
    id              TEXT PRIMARY KEY,
    base_url        TEXT NOT NULL UNIQUE,
    name            TEXT,
    version         TEXT,
    manifest_json   TEXT NOT NULL,
    enabled         INTEGER DEFAULT 1,
    added_at        TEXT,
    last_ok_at      TEXT,
    fail_count      INTEGER DEFAULT 0,
    last_fail_at    TEXT
);

CREATE TABLE IF NOT EXISTS aurora_ext (
    song_id         INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    play_count      INTEGER NOT NULL DEFAULT 0,
    last_played_at  TEXT,
    UNIQUE(song_id)
);

CREATE TABLE IF NOT EXISTS servers (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT    NOT NULL,
    name         TEXT    NOT NULL,
    base_url     TEXT    NOT NULL,
    username     TEXT    NOT NULL,
    added_at     TEXT    NOT NULL,
    last_sync_at TEXT,
    last_error   TEXT,
    UNIQUE(base_url, username)
);

CREATE TABLE IF NOT EXISTS smart_playlist_definitions (
    playlist_id INTEGER PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
    query       TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
"#;

/// A single migration step: (version, list of SQL statements).
struct Migration {
    version: i64,
    stmts: &'static [&'static str],
}

/// The migration ladder. Libraries of every version are out there: only append.
const MIGRATIONS: &[Migration] = &[
    // Version 1: base schema columns (added by ALTER for pre-existing DBs)
    Migration {
        version: 1,
        stmts: &[
            "ALTER TABLE playlists ADD COLUMN image_url TEXT",
            "ALTER TABLE songs ADD COLUMN file_format TEXT",
            "ALTER TABLE songs ADD COLUMN album_art_path TEXT",
            "ALTER TABLE playlist_songs ADD COLUMN start_time_ms INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE playlist_songs ADD COLUMN end_time_ms INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE playlists ADD COLUMN crossfade_enabled INTEGER DEFAULT NULL",
            "ALTER TABLE playlists ADD COLUMN crossfade_duration_s INTEGER DEFAULT NULL",
            "ALTER TABLE songs ADD COLUMN waveform_peaks TEXT",
            "ALTER TABLE songs ADD COLUMN dominant_color TEXT",
            "ALTER TABLE songs ADD COLUMN dominant_color_2 TEXT",
            "ALTER TABLE songs ADD COLUMN bleed_thumb BLOB",
            "ALTER TABLE songs ADD COLUMN bleed_region_x INTEGER",
            "ALTER TABLE songs ADD COLUMN bleed_region_y INTEGER",
            "ALTER TABLE songs ADD COLUMN bleed_region_w INTEGER",
            "ALTER TABLE songs ADD COLUMN bleed_region_h INTEGER",
            "ALTER TABLE songs ADD COLUMN file_mtime REAL",
            "ALTER TABLE songs ADD COLUMN replaygain_track_gain REAL",
            "ALTER TABLE songs ADD COLUMN replaygain_track_peak REAL",
            "ALTER TABLE songs ADD COLUMN replaygain_album_gain REAL",
            "ALTER TABLE songs ADD COLUMN replaygain_album_peak REAL",
            "ALTER TABLE songs ADD COLUMN bitrate INTEGER",
            "ALTER TABLE songs ADD COLUMN sample_rate INTEGER",
            "ALTER TABLE songs ADD COLUMN bit_depth INTEGER",
            "ALTER TABLE songs ADD COLUMN file_size INTEGER",
            "ALTER TABLE songs ADD COLUMN artists TEXT",
            "ALTER TABLE songs ADD COLUMN featured_artists TEXT",
        ],
    },
    // Version 2: composite index for title+artist lookups
    Migration {
        version: 2,
        stmts: &["CREATE INDEX IF NOT EXISTS idx_songs_title_artist ON songs(title, artist)"],
    },
    // Version 3: playlist dominant colors for cover bleed
    Migration {
        version: 3,
        stmts: &[
            "ALTER TABLE playlists ADD COLUMN dominant_color TEXT",
            "ALTER TABLE playlists ADD COLUMN dominant_color_2 TEXT",
        ],
    },
    // Version 4: addon proxy — addons table + song stream/artwork columns
    Migration {
        version: 4,
        stmts: &[
            "CREATE TABLE IF NOT EXISTS addons (
                id              TEXT PRIMARY KEY,
                base_url        TEXT NOT NULL UNIQUE,
                name            TEXT,
                version         TEXT,
                manifest_json   TEXT NOT NULL,
                enabled         INTEGER DEFAULT 1,
                added_at        TEXT,
                last_ok_at      TEXT,
                fail_count      INTEGER DEFAULT 0,
                last_fail_at    TEXT
            )",
            "ALTER TABLE songs ADD COLUMN stream_url TEXT",
            "ALTER TABLE songs ADD COLUMN stream_url_expires_at TEXT",
            "ALTER TABLE songs ADD COLUMN artwork_url TEXT",
        ],
    },
    // Version 5: heal last_fail_at for pre-existing v4 DBs that were
    // created before the column was added to the v4 migration group.
    Migration {
        version: 5,
        stmts: &[
            "ALTER TABLE addons ADD COLUMN last_fail_at TEXT",
        ],
    },    // Version 6 (v2.1): song metadata for field queries, missing-file marker,
    // play events under the listen threshold, scrobble queue, lyrics cache.
    // Play counts restart: counts recorded at play start are reset once.
    // Every statement must be safe on a fresh DB that INIT_SQL just created.
    Migration {
        version: 6,
        stmts: &[
            "ALTER TABLE songs ADD COLUMN year INTEGER",
            "ALTER TABLE songs ADD COLUMN genre TEXT",
            "ALTER TABLE songs ADD COLUMN track_number INTEGER",
            "ALTER TABLE songs ADD COLUMN disc_number INTEGER",
            "ALTER TABLE songs ADD COLUMN album_artist TEXT",
            "ALTER TABLE songs ADD COLUMN missing_since TEXT",
            "ALTER TABLE songs ADD COLUMN metadata_version INTEGER NOT NULL DEFAULT 0",
            "UPDATE aurora_ext SET play_count = 0, last_played_at = NULL",
            "CREATE TABLE IF NOT EXISTS play_events (
                id          INTEGER PRIMARY KEY,
                song_id     INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
                started_at  INTEGER NOT NULL,
                listened_ms INTEGER NOT NULL,
                source      TEXT,
                UNIQUE(song_id, started_at)
            )",
            "CREATE TABLE IF NOT EXISTS scrobble_queue (
                id            INTEGER PRIMARY KEY,
                play_event_id INTEGER NOT NULL REFERENCES play_events(id) ON DELETE CASCADE,
                provider      TEXT NOT NULL,
                title         TEXT NOT NULL,
                artist        TEXT NOT NULL,
                album         TEXT,
                duration_s    INTEGER,
                state         TEXT NOT NULL,
                attempts      INTEGER NOT NULL DEFAULT 0,
                next_retry_at INTEGER,
                last_error    TEXT,
                UNIQUE(play_event_id, provider)
            )",
            "CREATE TABLE IF NOT EXISTS lyrics_cache (
                song_id    INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
                source     TEXT NOT NULL,
                synced     TEXT,
                plain      TEXT,
                fetched_at INTEGER NOT NULL
            )",
            "CREATE INDEX IF NOT EXISTS idx_play_events_started_at ON play_events(started_at)",
            "CREATE INDEX IF NOT EXISTS idx_scrobble_queue_state_retry ON scrobble_queue(state, next_retry_at)",
            "CREATE INDEX IF NOT EXISTS idx_songs_missing_since ON songs(missing_since)",
            "CREATE INDEX IF NOT EXISTS idx_songs_year ON songs(year)",
            "CREATE INDEX IF NOT EXISTS idx_songs_genre ON songs(genre)",
        ],
    },
    // Version 7 (v2.1): playlists that stand for folders
    Migration {
        version: 7,
        stmts: &[
            "ALTER TABLE playlists ADD COLUMN folder_path TEXT",
            "ALTER TABLE watched_folders ADD COLUMN folder_playlists INTEGER NOT NULL DEFAULT 0",
        ],
    },
    // Version 8 (v2.1): a playlist's own shape of the fade; NULL = the one in Settings
    Migration {
        version: 8,
        stmts: &["ALTER TABLE playlists ADD COLUMN crossfade_curve TEXT"],
    },
    // Version 9: the user's own music servers.
    Migration {
        version: 9,
        stmts: &[
            "CREATE TABLE IF NOT EXISTS servers (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                kind         TEXT    NOT NULL,
                name         TEXT    NOT NULL,
                base_url     TEXT    NOT NULL,
                username     TEXT    NOT NULL,
                added_at     TEXT    NOT NULL,
                last_sync_at TEXT,
                last_error   TEXT,
                UNIQUE(base_url, username)
            )",
            "CREATE INDEX IF NOT EXISTS idx_songs_source_external ON songs(source, external_id)",
        ],
    },
    // Version 10: what a person typed about a song stays (db/edits.rs).
    Migration {
        version: 10,
        stmts: &[
            "ALTER TABLE songs ADD COLUMN user_edits TEXT",
            "CREATE INDEX IF NOT EXISTS idx_songs_user_edits ON songs(id) WHERE user_edits IS NOT NULL",
        ],
    },
    // Version 11 (v2.3): what a recording is known by, songs a playlist waits for, songs kept on this computer, and how
    // a server is looked at.
    Migration {
        version: 11,
        stmts: &[
            "ALTER TABLE songs ADD COLUMN isrc TEXT",
            // MusicBrainz' id of the recording
            "ALTER TABLE songs ADD COLUMN mbid TEXT",
            "CREATE INDEX IF NOT EXISTS idx_songs_isrc ON songs(isrc) WHERE isrc IS NOT NULL",
            "CREATE INDEX IF NOT EXISTS idx_songs_mbid ON songs(mbid) WHERE mbid IS NOT NULL",
            // position counts in one row with playlist_songs.position; line is what the imported list said
            "CREATE TABLE IF NOT EXISTS playlist_missing (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                playlist_id  INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
                position     INTEGER NOT NULL,
                title        TEXT    NOT NULL,
                artist       TEXT    NOT NULL,
                album        TEXT,
                duration     INTEGER,
                isrc         TEXT,
                mbid         TEXT,
                line         TEXT,
                refused      TEXT,
                start_time_ms INTEGER NOT NULL DEFAULT 0,
                end_time_ms  INTEGER NOT NULL DEFAULT 0,
                added_at     TEXT    NOT NULL
            )",
            "CREATE INDEX IF NOT EXISTS idx_playlist_missing_playlist ON playlist_missing(playlist_id)",
            // either a playlist or an album
            "CREATE TABLE IF NOT EXISTS kept_lists (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                playlist_id  INTEGER UNIQUE REFERENCES playlists(id) ON DELETE CASCADE,
                album        TEXT,
                album_artist TEXT    NOT NULL DEFAULT '',
                added_at     TEXT    NOT NULL,
                UNIQUE(album, album_artist),
                CHECK((playlist_id IS NULL) <> (album IS NULL))
            )",
            // the songs a kept album had when it was last looked at
            "CREATE TABLE IF NOT EXISTS kept_songs (
                list_id INTEGER NOT NULL REFERENCES kept_lists(id) ON DELETE CASCADE,
                song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
                PRIMARY KEY (list_id, song_id)
            ) WITHOUT ROWID",
            "CREATE INDEX IF NOT EXISTS idx_kept_songs_song ON kept_songs(song_id)",
            // stamp and size are the remote file's when the copy was made
            "CREATE TABLE IF NOT EXISTS kept_files (
                song_id        INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
                name           TEXT    NOT NULL UNIQUE,
                stamp          TEXT    NOT NULL,
                size           INTEGER NOT NULL,
                kept_at        TEXT    NOT NULL,
                last_played_at TEXT
            )",
            // minutes between two looks while Aurora is open; NULL = as in Settings, 0 = only by hand
            "ALTER TABLE servers ADD COLUMN look_every INTEGER",
            // how many songs the last look found gone and did not mark, until the user has decided
            "ALTER TABLE servers ADD COLUMN held_back INTEGER NOT NULL DEFAULT 0",
            // where the same server answers when `base_url` cannot be reached
            "ALTER TABLE servers ADD COLUMN second_url TEXT",
            // 1 = the user said yes to this add-on at an address of the home network
            "ALTER TABLE addons ADD COLUMN at_home INTEGER NOT NULL DEFAULT 0",
            // in a folder's playlist: the file there that brought the song in, if the song's own file is elsewhere
            "ALTER TABLE playlist_songs ADD COLUMN copy_path TEXT",
            // what the file or the server says for the album, where that is not what is shown (db/edits.rs)
            "ALTER TABLE songs ADD COLUMN album_tag TEXT",
            // every scan and sync from now on writes both; an album a person typed stays
            "UPDATE songs SET album_tag = album, album = aurora_album(album) \
             WHERE (file_path IS NOT NULL OR source LIKE 'server:%') AND aurora_album(album) <> album \
             AND CASE WHEN json_valid(user_edits) THEN json_type(user_edits, '$.album') END IS NULL",
        ],
    },
    // Version 12 (v2.4): what a source outside of the library has for a waiting song (db/waiting.rs, `Outside`).
    Migration { version: 12, stmts: &["ALTER TABLE playlist_missing ADD COLUMN outside TEXT"] },
    // Version 13 (v2.4): when a source was last asked for a waiting song and did not have it. Songs from YouTube without
    // lyrics are looked up again: they were asked about with the names of the video.
    Migration {
        version: 13,
        stmts: &[
            "ALTER TABLE playlist_missing ADD COLUMN not_found_at TEXT",
            "DELETE FROM lyrics_cache WHERE source = 'none' AND song_id IN (SELECT id FROM songs WHERE source = 'addon:aurora.youtube')",
        ],
    },
    // Version 14 (v2.4): songs a list brought in and that a source plays are songs of the library (db/sought.rs), and a list
    // says more about each. What was found for waiting rows goes over.
    Migration {
        version: 14,
        stmts: &[
            // line: the path in the list it came with; refused: files it is not; chosen: the listener said which one it is
            "CREATE TABLE IF NOT EXISTS sought (
                song_id INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
                line    TEXT,
                refused TEXT,
                chosen  INTEGER NOT NULL DEFAULT 0
            )",
            // db/queries.rs, `Facts`
            "ALTER TABLE playlist_missing ADD COLUMN facts TEXT",
            "INSERT INTO songs (title, artist, album, album_tag, duration, source, external_id, artwork_url, isrc, mbid, created_at, updated_at) \
             SELECT m.title, m.artist, aurora_album(m.album), NULLIF(m.album, aurora_album(m.album)), m.duration, 'addon:aurora.youtube', json_extract(m.outside, '$.id'), \
             json_extract(m.outside, '$.cover'), m.isrc, m.mbid, m.added_at, m.added_at FROM playlist_missing m \
             WHERE json_extract(m.outside, '$.id') NOT IN (SELECT external_id FROM songs WHERE source = 'addon:aurora.youtube' AND external_id IS NOT NULL) \
             GROUP BY json_extract(m.outside, '$.id')",
            "INSERT OR IGNORE INTO sought (song_id, line, refused, chosen) \
             SELECT s.id, m.line, m.refused, COALESCE(json_extract(m.outside, '$.chosen'), 0) \
             FROM playlist_missing m JOIN songs s ON s.source = 'addon:aurora.youtube' AND s.external_id = json_extract(m.outside, '$.id')",
            "INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms) \
             SELECT m.playlist_id, s.id, m.position, m.added_at, m.start_time_ms, m.end_time_ms \
             FROM playlist_missing m JOIN songs s ON s.source = 'addon:aurora.youtube' AND s.external_id = json_extract(m.outside, '$.id')",
            "DELETE FROM playlist_missing WHERE json_extract(outside, '$.id') IS NOT NULL",
            "ALTER TABLE playlist_missing DROP COLUMN outside",
            "ALTER TABLE playlist_missing DROP COLUMN not_found_at",
        ],
    },
    // Version 15 (v2.4): a soundtrack has the name of its film (album_name.rs). An album a person typed stays.
    Migration {
        version: 15,
        stmts: &["UPDATE songs SET album_tag = COALESCE(album_tag, album), album = aurora_album(COALESCE(album_tag, album)) \
             WHERE aurora_album(COALESCE(album_tag, album)) <> album \
             AND CASE WHEN json_valid(user_edits) THEN json_type(user_edits, '$.album') END IS NULL"],
    },
    // Version 16 (v2.4): how much later than their times say a song's words are sung, as the listener has set it.
    Migration {
        version: 16,
        stmts: &["CREATE TABLE IF NOT EXISTS lyrics_shift (song_id INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE, ms INTEGER NOT NULL)"],
    },
    // Version 17 (v2.4): `artist` names everybody the file names. It was the first of them, and "AC/DC" was "AC". Until
    // the files are read again (scanner/backfill.rs, servers.rs) the names stand there one by one.
    Migration {
        version: 17,
        stmts: &[
            "UPDATE songs SET artist = (SELECT group_concat(value, ', ') FROM json_each(songs.artists)), \
             metadata_version = CASE WHEN source LIKE 'server:%' THEN 0 ELSE MIN(metadata_version, 1) END \
             WHERE CASE WHEN json_valid(artists) THEN json_array_length(artists) ELSE 0 END > 1 \
             AND (source NOT LIKE 'server:%' AND file_path IS NOT NULL \
                  OR source IN (SELECT 'server:' || id FROM servers WHERE kind = 'webdav'))",
            "UPDATE songs SET album_artist = aurora_credit(album_artist) \
             WHERE aurora_credit(album_artist) <> album_artist AND source NOT LIKE 'server:%' \
             AND CASE WHEN json_valid(user_edits) THEN json_type(user_edits, '$.album_artist') END IS NULL",
            // what a person typed stays; what the file says beside it is read again
            "UPDATE songs SET metadata_version = MIN(metadata_version, 1) \
             WHERE CASE WHEN json_valid(user_edits) THEN json_type(user_edits, '$.artist') END IS NOT NULL \
             AND source NOT LIKE 'server:%' AND file_path IS NOT NULL",
        ],
    },
];

/// First version applied atomically (statements + stamp in one transaction).
const FIRST_TRANSACTIONAL_VERSION: i64 = 6;

/// Run the PRAGMA user_version migration ladder up to CURRENT_VERSION.
pub(crate) fn run_migrations(conn: &Connection) -> Result<()> {
    run_migrations_to(conn, CURRENT_VERSION)
}

/// Run the ladder up to `target` (tests build legacy databases with this).
fn run_migrations_to(conn: &Connection, target: i64) -> Result<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;

    if current > CURRENT_VERSION {
        anyhow::bail!(
            "This library was last opened by a newer Aurora, and this older one cannot read it. \
             Install the newer one again: your songs and playlists are all still there. \
             (library version {current}, this Aurora reads up to {CURRENT_VERSION})"
        );
    }

    // version 11 asks for the shown name of an album
    crate::filter::sql::register_functions(conn)?;

    // A fresh database (or one created before versioning existed) has every
    // column from INIT_SQL already, so it runs every step and ignores
    // "duplicate column"; a versioned one runs only the steps above it.
    for m in MIGRATIONS {
        if m.version > target || (current != 0 && m.version <= current) {
            continue;
        }
        if m.version >= FIRST_TRANSACTIONAL_VERSION {
            apply_atomically(conn, m)?;
        } else {
            apply_statements(conn, m)?;
            conn.pragma_update(None, "user_version", m.version)?;
        }
    }

    Ok(())
}

/// Execute a migration's statements, tolerating only "duplicate column".
fn apply_statements(conn: &Connection, m: &Migration) -> Result<()> {
    for stmt in m.stmts {
        match conn.execute_batch(stmt) {
            Err(e) if !e.to_string().contains("duplicate column") => return Err(e.into()),
            _ => {}
        }
    }
    Ok(())
}

/// Apply a migration and stamp its version in one transaction.
fn apply_atomically(conn: &Connection, m: &Migration) -> Result<()> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    // Another connection may have applied this step while we waited for the
    // write lock: re-check under the lock so it never runs twice.
    let now: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if now >= m.version {
        conn.execute_batch("COMMIT")?;
        return Ok(());
    }
    let result = apply_statements(conn, m)
        .and_then(|_| Ok(conn.pragma_update(None, "user_version", m.version)?))
        .and_then(|_| Ok(conn.execute_batch("COMMIT")?));
    if let Err(e) = result {
        let _ = conn.execute_batch("ROLLBACK");
        return Err(e.context(format!("schema migration to version {} failed", m.version)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Test: opening an already-current DB is a no-op (no destructive ALTERs).
    #[test]
    fn test_current_db_noop() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");

        // First open: create + migrate
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(INIT_SQL).unwrap();
        run_migrations(&conn).unwrap();
        conn.close().unwrap();

        // Second open: should be a no-op
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(INIT_SQL).unwrap();
        run_migrations(&conn).unwrap();

        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);

        // Verify all tables exist
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert!(tables.contains(&"songs".to_string()));
        assert!(tables.contains(&"playlists".to_string()));
        assert!(tables.contains(&"tags".to_string()));
        assert!(tables.contains(&"playlist_songs".to_string()));
        assert!(tables.contains(&"song_tags".to_string()));
        assert!(tables.contains(&"watched_folders".to_string()));
        assert!(tables.contains(&"addons".to_string()));
    }

    /// Test: old v4 DB (addons table without last_fail_at) is healed by v5.
    #[test]
    fn test_old_v4_db_healed_by_v5() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();

        // Real v5-era schema, then turn addons back into the v4 shape
        // (WITHOUT last_fail_at) + insert a row
        build_v5(&conn);
        conn.execute_batch(
            "DROP TABLE addons;
            CREATE TABLE IF NOT EXISTS addons (
                id              TEXT PRIMARY KEY,
                base_url        TEXT NOT NULL UNIQUE,
                name            TEXT,
                version         TEXT,
                manifest_json   TEXT NOT NULL,
                enabled         INTEGER DEFAULT 1,
                added_at        TEXT,
                last_ok_at      TEXT,
                fail_count      INTEGER DEFAULT 0
            );
            INSERT INTO addons (id, base_url, name, version, manifest_json)
            VALUES ('test-addon', 'https://example.com', 'Test', '1.0', '{\"id\":\"test-addon\"}');
            PRAGMA user_version = 4;
            "
        ).unwrap();

        // Verify last_fail_at does NOT exist
        let err = conn.query_row("SELECT last_fail_at FROM addons", [], |_| Ok(()));
        assert!(err.is_err());
        assert!(err.unwrap_err().to_string().contains("no such column"));

        // Run migrations — must heal to v5
        run_migrations(&conn).unwrap();

        // Verify last_fail_at exists now
        conn.query_row("SELECT last_fail_at FROM addons", [], |_| Ok(())).unwrap();

        // Verify user_version reaches CURRENT_VERSION
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);

        // Verify data survived
        let id: String = conn
            .query_row("SELECT id FROM addons", [], |row| row.get(0))
            .unwrap();
        assert_eq!(id, "test-addon");
    }

    /// Test: version beyond CURRENT_VERSION is rejected.
    #[test]
    fn test_future_version_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "user_version", 99).unwrap();
        drop(conn);

        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(INIT_SQL).unwrap();
        let result = run_migrations(&conn);
        assert!(result.is_err());
        assert!(
            result
                .unwrap_err()
                .to_string()
                .contains("library version 99")
        );
    }

    /// Test: fresh DB has aurora_ext table with correct schema.
    #[test]
    fn test_fresh_db_ext_table() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(INIT_SQL).unwrap();
        run_migrations(&conn).unwrap();

        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);

        // aurora_ext table must exist
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='aurora_ext'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(tables.len(), 1, "aurora_ext table must exist");

        // Insert a song and verify ext row works
        conn.execute_batch(
            "INSERT INTO songs (title, artist, created_at, updated_at)
             VALUES ('Test', 'Artist', '2025-01-01', '2025-01-01')",
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO aurora_ext (song_id, play_count, last_played_at)
             VALUES (1, 5, '2025-06-01T12:00:00Z')",
        )
        .unwrap();
        let (pc, lpa): (i64, Option<String>) = conn
            .query_row(
                "SELECT play_count, last_played_at FROM aurora_ext WHERE song_id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(pc, 5);
        assert!(lpa.is_some());

        // songs and playlists tables must NOT have ext columns
        let err = conn.query_row("SELECT play_count FROM songs WHERE id = 1", [], |_| Ok(()));
        assert!(err.is_err(), "songs table must not have play_count column");

        let err = conn.query_row("SELECT type FROM playlists", [], |_| Ok(()));
        assert!(err.is_err(), "playlists table must not have type column");
    }

    /// Test: a genuine v5 DB (v2.0.0 schema, built through the v5-era
    /// INIT_SQL and ladder) upgrades to v6, keeps every row, and has its play
    /// counts reset (2026-11-18 decision: counts restart under the listen rule).
    #[test]
    fn test_v5_db_upgrades_to_v6() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();
        build_v5(&conn);
        seed_v5_rows(&conn);

        run_migrations(&conn).unwrap();

        assert_eq!(user_version(&conn), CURRENT_VERSION);

        // Every pre-existing row survived
        let (title, artist): (String, String) = conn
            .query_row("SELECT title, artist FROM songs WHERE id = 1", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!((title.as_str(), artist.as_str()), ("MySong", "MyArtist"));
        assert_eq!(count(&conn, "playlists"), 1);
        assert_eq!(count(&conn, "playlist_songs"), 1);
        assert_eq!(count(&conn, "tags"), 1);
        assert_eq!(count(&conn, "song_tags"), 1);
        assert_eq!(count(&conn, "aurora_ext"), 1);

        // Play stats are reset once, the row itself is kept
        let (pc, lpa): (i64, Option<String>) = conn
            .query_row(
                "SELECT play_count, last_played_at FROM aurora_ext WHERE song_id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(pc, 0);
        assert!(lpa.is_none());

        // New song columns exist with their defaults
        let (year, mv): (Option<i64>, i64) = conn
            .query_row("SELECT year, metadata_version FROM songs WHERE id = 1", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert!(year.is_none());
        assert_eq!(mv, 0);

        // Play stats still live in aurora_ext, not on songs
        let err = conn.query_row("SELECT play_count FROM songs WHERE id = 1", [], |_| Ok(()));
        assert!(err.is_err(), "songs table must not have play_count column");
    }

    /// Test: fresh DB creates smart_playlist_definitions and reaches CURRENT_VERSION.
    #[test]
    fn test_fresh_db_creates_smart_playlist_definitions() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(INIT_SQL).unwrap();
        run_migrations(&conn).unwrap();

        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);

        // smart_playlist_definitions table must exist
        let tables: Vec<String> = conn
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='smart_playlist_definitions'",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(tables.len(), 1, "smart_playlist_definitions table must exist");

        // Verify the schema: playlist_id INTEGER PK referencing playlists(id)
        let cols: Vec<String> = conn
            .prepare("PRAGMA table_info(smart_playlist_definitions)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(cols.contains(&"playlist_id".to_string()));
        assert!(cols.contains(&"query".to_string()));
        assert!(cols.contains(&"created_at".to_string()));
        assert!(cols.contains(&"updated_at".to_string()));

        // Verify FK: inserting a definition referencing a nonexistent playlist must fail
        let err = conn.execute_batch(
            "INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at)
             VALUES (999, 'title contains test', '2025-01-01', '2025-01-01')",
        );
        assert!(err.is_err(), "FK constraint must reject nonexistent playlist_id");
    }

    /// Test: opening a file-backed legacy v5 DB (built through the v5-era
    /// path, without smart_playlist_definitions) adds the table, upgrades to
    /// v6, preserves an existing playlist row, and leaves a v5 backup.
    #[test]
    fn test_v5_file_db_creates_smart_playlist_definitions() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            build_v5(&conn);
            conn.execute_batch("DROP TABLE IF EXISTS smart_playlist_definitions")
                .unwrap();
            conn.execute_batch(
                "INSERT INTO playlists (name, created_at, updated_at)
                 VALUES ('Existing Playlist', '2025-06-01', '2025-06-01')",
            )
            .unwrap();
            assert!(!table_exists(&conn, "smart_playlist_definitions"));
        }

        // Reopen with open_and_migrate (simulates app restart after code update)
        let conn = crate::db::open_and_migrate(&db_path).unwrap();

        assert_eq!(user_version(&conn), CURRENT_VERSION);
        assert!(
            table_exists(&conn, "smart_playlist_definitions"),
            "smart_playlist_definitions table must exist after reopen"
        );
        let pl_name: String = conn
            .query_row("SELECT name FROM playlists WHERE id = 1", [], |row| row.get(0))
            .unwrap();
        assert_eq!(pl_name, "Existing Playlist", "existing playlist row must survive");
        assert!(crate::db::pre_v6_backup_path(&db_path).is_file());
    }

    /// Test: a non-duplicate-column migration failure (e.g., "no such table")
    /// must propagate as an error, NOT be silently swallowed.
    #[test]
    fn test_non_duplicate_migration_failure_propagates() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();

        // Create a minimal schema without the 'songs' table
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
            CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
            PRAGMA user_version = 0;",
        )
        .unwrap();

        // Run migrations — the v1 "ALTER TABLE songs ADD COLUMN file_format TEXT"
        // will fail with "no such table: songs" because INIT_SQL was never run.
        // This must propagate as an error (not be swallowed).
        let result = run_migrations(&conn);
        assert!(result.is_err(), "migration must fail when base table is missing");
        let msg = result.unwrap_err().to_string();
        assert!(
            msg.contains("no such table") || msg.contains("songs"),
            "error must mention the missing table: {msg}"
        );
    }

    // ── v6 policy (2026-11-18): user_version advances; v5 is backed up first ──

    /// The v2.0.0 (schema 5) INIT_SQL, frozen. Used to build genuine legacy DBs.
    const V5_INIT_SQL: &str = include_str!("fixtures/v5_init.sql");

    /// Build a genuine v5 database: the v5-era INIT_SQL plus the ladder up to 5.
    fn build_v5(conn: &Connection) {
        conn.execute_batch(V5_INIT_SQL).unwrap();
        run_migrations_to(conn, 5).unwrap();
        assert_eq!(user_version(conn), 5);
    }

    /// One row in every user-data table, plus a non-zero play count.
    fn seed_v5_rows(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO songs (title, artist, created_at, updated_at, file_path)
              VALUES ('MySong', 'MyArtist', '2025-06-01', '2025-06-01', '/music/song.mp3');
             INSERT INTO playlists (name, created_at, updated_at)
              VALUES ('MyPlaylist', '2025-06-01', '2025-06-01');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at)
              VALUES (1, 1, 0, '2025-06-01');
             INSERT INTO tags (name, created_at) VALUES ('rock', '2025-06-01');
             INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1);
             INSERT INTO aurora_ext (song_id, play_count, last_played_at)
              VALUES (1, 7, '2025-06-02T10:00:00.000000+00:00');",
        )
        .unwrap();
    }

    fn user_version(conn: &Connection) -> i64 {
        conn.pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap()
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    fn table_exists(conn: &Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
            [name],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
            == 1
    }

    fn index_exists(conn: &Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?1",
            [name],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
            == 1
    }

    fn column_exists(conn: &Connection, table: &str, col: &str) -> bool {
        conn.prepare(&format!("PRAGMA table_info({table})"))
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .any(|c| c.unwrap() == col)
    }

    /// A file-backed v5 DB with data, closed, ready to be opened by new code.
    fn v5_file(dir: &std::path::Path) -> std::path::PathBuf {
        let db_path = dir.join("aurora.db");
        let conn = Connection::open(&db_path).unwrap();
        build_v5(&conn);
        seed_v5_rows(&conn);
        drop(conn);
        db_path
    }

    #[test]
    fn test_migration_versions_are_sequential() {
        for (i, m) in MIGRATIONS.iter().enumerate() {
            assert_eq!(m.version, i as i64 + 1, "MIGRATIONS[{i}] has version {}", m.version);
        }
        assert_eq!(CURRENT_VERSION, 17);
    }

    #[test]
    fn test_fresh_db_has_every_v6_table_column_and_index() {
        let conn = crate::db::open_memory().unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        for t in ["play_events", "scrobble_queue", "lyrics_cache", "aurora_ext"] {
            assert!(table_exists(&conn, t), "missing table {t}");
        }
        for c in [
            "year", "genre", "track_number", "disc_number", "album_artist",
            "missing_since", "metadata_version",
        ] {
            assert!(column_exists(&conn, "songs", c), "missing songs.{c}");
        }
        for i in [
            "idx_play_events_started_at", "idx_scrobble_queue_state_retry",
            "idx_songs_missing_since", "idx_songs_year", "idx_songs_genre",
        ] {
            assert!(index_exists(&conn, i), "missing index {i}");
        }
        // play_events is retry-safe: one row per (song, start)
        conn.execute_batch(
            "INSERT INTO songs (title, artist, created_at, updated_at) VALUES ('t','a','x','x');
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 100, 30000);",
        )
        .unwrap();
        let dup = conn.execute(
            "INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 100, 30000)",
            [],
        );
        assert!(dup.is_err(), "duplicate (song_id, started_at) must be rejected");
    }

    #[test]
    fn test_open_and_migrate_backs_up_v5_before_upgrading() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());

        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);

        let bak = crate::db::pre_v6_backup_path(&db_path);
        assert!(bak.is_file(), "backup must exist at {}", bak.display());
        let b = Connection::open(&bak).unwrap();
        assert_eq!(user_version(&b), 5, "backup must still be a v5 database");
        let pc: i64 = b
            .query_row("SELECT play_count FROM aurora_ext WHERE song_id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pc, 7, "backup keeps the pre-reset play count");
        assert_eq!(count(&b, "songs"), 1);
        assert!(!column_exists(&b, "songs", "year"));
    }

    #[test]
    fn test_v6_db_reopen_is_noop_and_takes_no_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("aurora.db");
        // Fresh file: nothing existed before, so nothing to back up
        drop(crate::db::open_and_migrate(&db_path).unwrap());
        let bak = crate::db::pre_v6_backup_path(&db_path);
        assert!(!bak.exists(), "a fresh database must not be backed up");

        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        conn.execute_batch(
            "INSERT INTO songs (title, artist, created_at, updated_at) VALUES ('t','a','x','x');
             INSERT INTO aurora_ext (song_id, play_count) VALUES (1, 3);",
        )
        .unwrap();
        drop(conn);
        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        let pc: i64 = conn
            .query_row("SELECT play_count FROM aurora_ext WHERE song_id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pc, 3, "reopening a v6 database must not reset play counts");
        assert!(!bak.exists(), "a v6 database must not be backed up");
    }

    #[test]
    fn test_ladder_twice_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();
        build_v5(&conn);
        seed_v5_rows(&conn);
        run_migrations(&conn).unwrap();
        conn.execute_batch("UPDATE aurora_ext SET play_count = 2 WHERE song_id = 1")
            .unwrap();
        run_migrations(&conn).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        let pc: i64 = conn
            .query_row("SELECT play_count FROM aurora_ext WHERE song_id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pc, 2);
        // Re-running every v6 statement on a v6 schema is also harmless
        // (the fresh-DB path does exactly that after INIT_SQL)
        let conn2 = Connection::open_in_memory().unwrap();
        conn2.execute_batch(INIT_SQL).unwrap();
        run_migrations(&conn2).unwrap();
        assert_eq!(user_version(&conn2), CURRENT_VERSION);
    }

    /// What a test build of v2.1 left on a user's machine: a v6 library in use.
    fn v6_file(dir: &std::path::Path) -> std::path::PathBuf {
        let db_path = v5_file(dir);
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 6).unwrap();
        conn.execute_batch(
            "UPDATE songs SET year = 1999, genre = 'jazz', metadata_version = 1;
             UPDATE aurora_ext SET play_count = 4;
             INSERT INTO watched_folders (folder_path) VALUES ('/music');
             INSERT INTO play_events (id, song_id, started_at, listened_ms) VALUES (1, 1, 10, 20);
             INSERT INTO scrobble_queue (play_event_id, provider, title, artist, state)
               VALUES (1, 'listenbrainz', 'MySong', 'MyArtist', 'pending');
             INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES (1, 'x', 'la', 1);
             INSERT INTO addons (id, base_url, manifest_json) VALUES ('a', 'https://example.com', '{}');
             INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at)
               VALUES (1, 'year > 1990', 'x', 'x');",
        )
        .unwrap();
        assert_eq!(user_version(&conn), 6);
        db_path
    }

    const V6_TABLES: [&str; 12] = [
        "songs", "playlists", "playlist_songs", "tags", "song_tags", "aurora_ext",
        "watched_folders", "play_events", "scrobble_queue", "lyrics_cache", "addons",
        "smart_playlist_definitions",
    ];

    /// Every row of every table, by the columns `conn` has now.
    fn dump(conn: &Connection, columns_of: &Connection) -> Vec<Vec<String>> {
        V6_TABLES
            .iter()
            .map(|table| {
                let names: Vec<String> = columns_of
                    .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
                    .unwrap()
                    .query_map([], |r| r.get(0))
                    .unwrap()
                    .collect::<rusqlite::Result<_>>()
                    .unwrap();
                let sql = format!("SELECT quote({}) FROM {table}", names.join(") || quote("));
                conn.prepare(&sql)
                    .unwrap()
                    .query_map([], |r| r.get(0))
                    .unwrap()
                    .collect::<rusqlite::Result<_>>()
                    .unwrap()
            })
            .collect()
    }

    #[test]
    fn a_v6_library_is_backed_up_and_upgraded_to_v9_with_everything_in_it() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v6_file(tmp.path());
        let old = tmp.path().join("copy-of-v6.db");
        std::fs::copy(&db_path, &old).unwrap();
        let old = Connection::open(&old).unwrap();

        for _ in 0..2 {
            let conn = crate::db::open_and_migrate(&db_path).unwrap();
            assert_eq!(user_version(&conn), CURRENT_VERSION);
            assert!(table_exists(&conn, "servers"));
            assert_eq!(dump(&conn, &old), dump(&old, &old));
            assert!(column_exists(&conn, "playlists", "folder_path"));
            assert!(column_exists(&conn, "playlists", "crossfade_curve"));
            let flag: i64 = conn
                .query_row("SELECT folder_playlists FROM watched_folders", [], |r| r.get(0))
                .unwrap();
            assert_eq!(flag, 0);
        }

        let bak = tmp.path().join("aurora.db.pre-v7.bak");
        let backup = Connection::open(&bak).unwrap();
        assert_eq!(user_version(&backup), 6);
        assert_eq!(dump(&backup, &old), dump(&old, &old));
        assert!(!crate::db::pre_v6_backup_path(&db_path).exists());
        assert!(!tmp.path().join("aurora.db.pre-v7.2.bak").exists());
        assert!(!tmp.path().join("aurora.db.pre-v8.bak").exists());
        assert!(!tmp.path().join("aurora.db.pre-v9.bak").exists());
    }

    /// A v2.1 library: folder playlists and watched folders in use.
    fn v7_file(dir: &std::path::Path) -> std::path::PathBuf {
        let db_path = v6_file(dir);
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 7).unwrap();
        conn.execute_batch(
            "INSERT INTO watched_folders (folder_path, folder_playlists) VALUES ('/more', 1);
             INSERT INTO playlists (name, folder_path, created_at, updated_at)
               VALUES ('more', '/more', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (2, 1, 0, 'x');",
        )
        .unwrap();
        assert_eq!(user_version(&conn), 7);
        assert!(!table_exists(&conn, "servers"));
        db_path
    }

    /// A library of the test builds with a fade's shape per playlist.
    fn v8_file(dir: &std::path::Path) -> std::path::PathBuf {
        let db_path = v7_file(dir);
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 8).unwrap();
        conn.execute_batch("UPDATE playlists SET crossfade_curve = 'lagged' WHERE id = 2")
            .unwrap();
        assert_eq!(user_version(&conn), 8);
        assert!(!table_exists(&conn, "servers"));
        db_path
    }

    /// Upgrade a v7 or v8 file twice; the copy taken first is the file as it was.
    fn assert_upgrades_to_v9(dir: &std::path::Path, db_path: &std::path::Path) {
        let was = dir.join("copy.db");
        std::fs::copy(db_path, &was).unwrap();
        let old = Connection::open(&was).unwrap();
        let from = user_version(&old);
        let bak = dir.join("aurora.db.pre-v9.bak");
        let mut first_copy = Vec::new();

        for start in 0..2 {
            let conn = crate::db::open_and_migrate(db_path).unwrap();
            assert_eq!(user_version(&conn), CURRENT_VERSION);
            assert!(table_exists(&conn, "servers"));
            assert!(column_exists(&conn, "playlists", "crossfade_curve"));
            assert_eq!(dump(&conn, &old), dump(&old, &old));
            assert_eq!(count(&conn, "servers"), 0);
            if start == 0 {
                first_copy = std::fs::read(&bak).unwrap();
            }
        }

        assert_eq!(std::fs::read(&bak).unwrap(), first_copy, "a second start changes nothing");
        let backup = Connection::open(&bak).unwrap();
        assert_eq!(user_version(&backup), from);
        assert!(!table_exists(&backup, "servers"), "written before the step to 9");
        assert_eq!(dump(&backup, &old), dump(&old, &old));
        let copies: Vec<_> = dir_names(dir).into_iter().filter(|n| n.ends_with(".bak")).collect();
        assert_eq!(copies, ["aurora.db.pre-v9.bak"]);
    }

    #[test]
    fn a_v7_library_is_backed_up_and_upgraded_to_v9_with_everything_in_it() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v7_file(tmp.path());
        assert_upgrades_to_v9(tmp.path(), &db_path);
    }

    #[test]
    fn a_v8_library_is_backed_up_and_upgraded_to_v9_and_keeps_its_fade_shapes() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v8_file(tmp.path());
        assert_upgrades_to_v9(tmp.path(), &db_path);
        let conn = Connection::open(&db_path).unwrap();
        let shape: String = conn
            .query_row("SELECT crossfade_curve FROM playlists WHERE id = 2", [], |r| r.get(0))
            .unwrap();
        assert_eq!(shape, "lagged");
    }

    /// The library of the first build with music servers, with what one sync left in it.
    fn v9_file(dir: &std::path::Path) -> std::path::PathBuf {
        let db_path = v8_file(dir);
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 9).unwrap();
        conn.execute_batch(
            "INSERT INTO servers (kind, name, base_url, username, added_at) VALUES ('subsonic', 'n', 'http://h', 'u', 'x');
             INSERT INTO songs (title, artist, source, external_id, created_at, updated_at)
               VALUES ('Far', 'B', 'server:1', 's1', 'x', 'x');",
        )
        .unwrap();
        assert_eq!(user_version(&conn), 9);
        assert!(!column_exists(&conn, "songs", "user_edits"));
        db_path
    }

    #[test]
    fn a_library_of_the_version_before_this_one_is_copied_first() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v10_file(tmp.path());
        run_migrations_to(&Connection::open(&db_path).unwrap(), CURRENT_VERSION - 1).unwrap();
        drop(crate::db::open_and_migrate(&db_path).unwrap());
        let copy = tmp.path().join(format!("aurora.db.pre-v{CURRENT_VERSION}.bak"));
        assert_eq!(user_version(&Connection::open(copy).unwrap()), CURRENT_VERSION - 1);
    }

    #[test]
    fn libraries_of_8_and_9_get_the_marks_once_with_one_backup_and_every_row() {
        for (make, from, bak) in [
            (v8_file as fn(&std::path::Path) -> std::path::PathBuf, 8, "aurora.db.pre-v9.bak"),
            (v9_file, 9, "aurora.db.pre-v10.bak"),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let db_path = make(tmp.path());
            let was = tmp.path().join("copy.db");
            std::fs::copy(&db_path, &was).unwrap();
            let old = Connection::open(&was).unwrap();
            let mut first_copy = Vec::new();

            for start in 0..2 {
                let conn = crate::db::open_and_migrate(&db_path).unwrap();
                assert_eq!(user_version(&conn), CURRENT_VERSION);
                assert!(column_exists(&conn, "songs", "user_edits"));
                assert!(index_exists(&conn, "idx_songs_user_edits"));
                assert_eq!(dump(&conn, &old), dump(&old, &old), "from {from}");
                let marked: i64 = conn
                    .query_row("SELECT COUNT(*) FROM songs WHERE user_edits IS NOT NULL", [], |r| r.get(0))
                    .unwrap();
                assert_eq!(marked, 0);
                if start == 0 {
                    first_copy = std::fs::read(tmp.path().join(bak)).unwrap();
                }
            }

            assert_eq!(std::fs::read(tmp.path().join(bak)).unwrap(), first_copy, "a second start changes nothing");
            let backup = Connection::open(tmp.path().join(bak)).unwrap();
            assert_eq!(user_version(&backup), from);
            assert!(!column_exists(&backup, "songs", "user_edits"));
            assert_eq!(dump(&backup, &old), dump(&old, &old));
            let copies: Vec<_> = dir_names(tmp.path()).into_iter().filter(|n| n.ends_with(".bak")).collect();
            assert_eq!(copies, [bak]);
        }
    }

    /// A library of v2.2, with an edit of the user's and a song of a server's.
    fn v10_file(dir: &std::path::Path) -> std::path::PathBuf {
        let db_path = v9_file(dir);
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 10).unwrap();
        conn.execute_batch("UPDATE songs SET user_edits = 'title' WHERE title = 'Far'").unwrap();
        assert_eq!(user_version(&conn), 10);
        db_path
    }

    const V11_TABLES: [&str; 4] = ["playlist_missing", "kept_lists", "kept_songs", "kept_files"];

    #[test]
    fn a_v10_library_is_backed_up_once_and_keeps_every_row() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v10_file(tmp.path());
        let was = tmp.path().join("copy.db");
        std::fs::copy(&db_path, &was).unwrap();
        let old = Connection::open(&was).unwrap();
        let bak = tmp.path().join("aurora.db.pre-v11.bak");

        for _ in 0..2 {
            let conn = crate::db::open_and_migrate(&db_path).unwrap();
            assert_eq!(user_version(&conn), CURRENT_VERSION);
            for table in V11_TABLES {
                assert!(table_exists(&conn, table), "{table}");
                assert_eq!(count(&conn, table), 0, "{table}");
            }
            for (table, column) in [
                ("songs", "isrc"), ("songs", "mbid"), ("servers", "look_every"), ("servers", "held_back"),
                ("servers", "second_url"), ("addons", "at_home"), ("playlist_songs", "copy_path"),
                ("songs", "album_tag"),
            ] {
                assert!(column_exists(&conn, table, column), "{table}.{column}");
            }
            assert_eq!(dump(&conn, &old), dump(&old, &old));
            assert_eq!(count(&conn, "servers"), 1);
        }

        let backup = Connection::open(&bak).unwrap();
        assert_eq!(user_version(&backup), 10);
        assert_eq!(dump(&backup, &old), dump(&old, &old));
        let copies: Vec<_> = dir_names(tmp.path()).into_iter().filter(|n| n.ends_with(".bak")).collect();
        assert_eq!(copies, ["aurora.db.pre-v11.bak"]);
    }

    #[test]
    fn a_v11_library_is_backed_up_once_and_keeps_its_waiting_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v10_file(tmp.path());
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 11).unwrap();
        conn.execute_batch(
            "INSERT INTO playlists (id, name, created_at, updated_at) VALUES (77, 'P', 'x', 'x');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, added_at) VALUES (77, 0, 'Gone', 'A', 'x');",
        )
        .unwrap();
        drop(conn);
        for _ in 0..2 {
            let conn = crate::db::open_and_migrate(&db_path).unwrap();
            assert_eq!(user_version(&conn), CURRENT_VERSION);
            let row = conn.query_row("SELECT title, facts FROM playlist_missing", [], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)));
            assert_eq!(row.unwrap(), ("Gone".to_string(), None));
        }
        assert_eq!(user_version(&Connection::open(tmp.path().join("aurora.db.pre-v12.bak")).unwrap()), 11);
        let copies: Vec<_> = dir_names(tmp.path()).into_iter().filter(|n| n.ends_with(".bak")).collect();
        assert_eq!(copies, ["aurora.db.pre-v12.bak"]);
    }

    #[test]
    fn a_v12_library_is_backed_up_once_and_keeps_what_was_found() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v10_file(tmp.path());
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, 12).unwrap();
        conn.execute_batch(
            r#"INSERT INTO playlists (id, name, created_at, updated_at) VALUES (77, 'P', 'x', 'x');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, added_at, outside) VALUES
               (77, 0, 'Gone', 'A', 'x', NULL), (77, 1, 'One', 'A', 'x', '{"id":"aaaaaaaaaa1","cover":"c"}'),
               (77, 2, 'Two', 'A', 'x', '{"id":"aaaaaaaaaa2","cover":null,"chosen":true}');
             INSERT INTO songs (id, title, artist, source, created_at, updated_at) VALUES
               (901, 'a', 'b', 'addon:aurora.youtube', 'x', 'x'), (902, 'a', 'b', 'addon:other', 'x', 'x');
             INSERT INTO lyrics_cache (song_id, source, fetched_at) VALUES (901, 'none', 1), (902, 'none', 1);"#,
        )
        .unwrap();
        drop(conn);
        for _ in 0..2 {
            let conn = crate::db::open_and_migrate(&db_path).unwrap();
            assert_eq!(user_version(&conn), CURRENT_VERSION);
            let text = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, String>(0)).unwrap();
            assert_eq!(text("SELECT group_concat(title || position) FROM playlist_missing"), "Gone0");
            assert_eq!(
                text(
                    "SELECT group_concat(p.position || title || external_id || IFNULL(artwork_url, '-') || chosen, ' ' ORDER BY p.position) \
                     FROM playlist_songs p JOIN songs s ON s.id = p.song_id JOIN sought o ON o.song_id = s.id"
                ),
                "1Oneaaaaaaaaaa1c0 2Twoaaaaaaaaaa2-1"
            );
            let left = conn.query_row("SELECT group_concat(song_id) FROM lyrics_cache WHERE song_id > 900", [], |r| r.get::<_, String>(0));
            assert_eq!(left.unwrap(), "902");
        }
        assert_eq!(user_version(&Connection::open(tmp.path().join("aurora.db.pre-v13.bak")).unwrap()), 12);
        let copies: Vec<_> = dir_names(tmp.path()).into_iter().filter(|n| n.ends_with(".bak")).collect();
        assert_eq!(copies, ["aurora.db.pre-v13.bak"]);
    }

    #[test]
    fn songs_of_a_v10_library_go_under_their_film_once() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v10_file(tmp.path());
        let old = Connection::open(&db_path).unwrap();
        old.execute_batch(
            r#"DELETE FROM songs;
             INSERT INTO songs (id, title, artist, album, file_path, source, external_id, user_edits, created_at, updated_at) VALUES
               (1, 'a', 'A', 'a (From "Harbor Lights") - Single', '/m/a.mp3', 'local_scan', NULL, NULL, 'x', 'x'),
               (2, 'b', 'A', 'b [Music from “Harbor Lights”]', NULL, 'server:1', 's2', '{"title":"B"}', 'x', 'x'),
               (3, 'c', 'A', 'c (From "My Name")', '/m/c.mp3', 'local_scan', NULL, '{"album":"c (From \"Harbor Lights\")"}', 'x', 'x'),
               (4, 'd', 'A', 'd (From Harbor Lights)', '/m/d.mp3', 'local_scan', NULL, NULL, 'x', 'x'),
               (5, 'e', 'A', NULL, '/m/e.mp3', 'local_scan', NULL, NULL, 'x', 'x'),
               (6, 'f', 'A', 'Harbor Lights (Original Motion Picture Soundtrack)', NULL, 'addon:x', 's6', NULL, 'x', 'x');"#,
        )
        .unwrap();
        drop(old);

        for start in 0..2 {
            let conn = crate::db::open_and_migrate(&db_path).unwrap();
            let rows: Vec<(Option<String>, Option<String>, String)> = conn
                .prepare("SELECT album, album_tag, updated_at FROM songs WHERE id < 7 ORDER BY id")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            let row = |album: &str, tag: Option<&str>| (Some(album.to_string()), tag.map(str::to_string), "x".to_string());
            assert_eq!(
                rows,
                [
                    row("Harbor Lights", Some(r#"a (From "Harbor Lights") - Single"#)),
                    row("Harbor Lights", Some("b [Music from “Harbor Lights”]")),
                    row(r#"c (From "My Name")"#, None),
                    row("d (From Harbor Lights)", None),
                    (None, None, "x".to_string()),
                    row("Harbor Lights", Some("Harbor Lights (Original Motion Picture Soundtrack)")),
                ]
            );
            // the next start does not look again
            if start == 0 {
                let by_hand = r#"INSERT INTO songs (id, title, artist, album, file_path, source, created_at, updated_at)
                    VALUES (7, 'g', 'A', 'g (From "Harbor Lights")', '/m/g.mp3', 'local_scan', 'x', 'x')"#;
                conn.execute_batch(by_hand).unwrap();
            } else {
                let album: String = conn.query_row("SELECT album FROM songs WHERE id = 7", [], |r| r.get(0)).unwrap();
                assert_eq!(album, r#"g (From "Harbor Lights")"#);
            }
        }
    }

    #[test]
    fn no_step_from_10_without_its_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let long = unbackupable(tmp.path(), v10_file(tmp.path()));
        assert!(crate::db::open_and_migrate(&long).is_err());
        let conn = Connection::open(&long).unwrap();
        assert_eq!(user_version(&conn), 10);
        assert!(!table_exists(&conn, "kept_files"));
    }

    #[test]
    fn a_list_is_kept_once_and_goes_with_its_playlist() {
        let conn = crate::db::open_memory().unwrap();
        conn.execute_batch(
            "INSERT INTO playlists (name, created_at, updated_at) VALUES ('p', 'x', 'x');
             INSERT INTO kept_lists (playlist_id, added_at) VALUES (1, 'x');
             INSERT INTO kept_lists (album, added_at) VALUES ('a', 'x');
             INSERT INTO kept_lists (album, album_artist, added_at) VALUES ('a', 'b', 'x');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, added_at) VALUES (1, 0, 't', 'a', 'x');",
        )
        .unwrap();
        for twice in [
            "INSERT INTO kept_lists (playlist_id, added_at) VALUES (1, 'x')",
            "INSERT INTO kept_lists (album, added_at) VALUES ('a', 'x')",
            "INSERT INTO kept_lists (added_at) VALUES ('x')",
            "INSERT INTO kept_lists (playlist_id, album, added_at) VALUES (1, 'c', 'x')",
        ] {
            assert!(conn.execute_batch(twice).is_err(), "{twice}");
        }
        conn.execute_batch("DELETE FROM playlists").unwrap();
        assert_eq!(count(&conn, "kept_lists"), 2);
        assert_eq!(count(&conn, "playlist_missing"), 0);
    }

    #[test]
    fn no_step_from_9_without_its_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let long = unbackupable(tmp.path(), v9_file(tmp.path()));
        assert!(crate::db::open_and_migrate(&long).is_err());
        let conn = Connection::open(&long).unwrap();
        assert_eq!(user_version(&conn), 9);
        assert!(!column_exists(&conn, "songs", "user_edits"));
    }

    #[test]
    fn a_v5_library_goes_to_v9_with_the_one_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        assert_good_v5_backup(&crate::db::pre_v6_backup_path(&db_path));
        assert!(!tmp.path().join("aurora.db.pre-v7.bak").exists());
        assert!(!tmp.path().join("aurora.db.pre-v9.bak").exists());
    }

    #[test]
    fn a_fresh_database_is_v9_and_takes_no_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let fresh = tmp.path().join("aurora.db");
        for _ in 0..2 {
            let conn = crate::db::open_and_migrate(&fresh).unwrap();
            assert_eq!(user_version(&conn), CURRENT_VERSION);
        }
        assert!(!dir_names(tmp.path()).iter().any(|n| n.ends_with(".bak")));
    }

    #[test]
    fn test_v9_adds_the_servers_table_and_never_reuses_an_id() {
        let conn = crate::db::open_memory().unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        assert!(table_exists(&conn, "servers"));
        assert!(index_exists(&conn, "idx_songs_source_external"));
        let add = "INSERT INTO servers (kind, name, base_url, username, added_at) \
                   VALUES ('subsonic', 'n', 'http://h', 'u', 'x')";
        conn.execute_batch(add).unwrap();
        conn.execute_batch("DELETE FROM servers").unwrap();
        conn.execute_batch(add).unwrap();
        let id: i64 = conn.query_row("SELECT id FROM servers", [], |r| r.get(0)).unwrap();
        assert_eq!(id, 2);
    }

    #[test]
    fn test_no_v9_without_its_backup() {
        for (make, version) in [(v7_file as fn(&std::path::Path) -> _, 7), (v8_file, 8)] {
            let tmp = tempfile::tempdir().unwrap();
            let long = unbackupable(tmp.path(), make(tmp.path()));
            assert!(crate::db::open_and_migrate(&long).is_err());
            let conn = Connection::open(&long).unwrap();
            assert_eq!(user_version(&conn), version);
            assert!(!table_exists(&conn, "servers"));
        }
    }

    #[test]
    fn a_v7_step_that_fails_leaves_v6() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = Connection::open(v6_file(tmp.path())).unwrap();
        conn.execute_batch("DROP TABLE watched_folders").unwrap();
        assert!(run_migrations(&conn).is_err());
        assert_eq!(user_version(&conn), 6);
        assert!(!column_exists(&conn, "playlists", "folder_path"));
    }

    #[test]
    fn test_mid_migration_failure_leaves_db_at_v5() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let conn = Connection::open(&db_path).unwrap();
        build_v5(&conn);
        seed_v5_rows(&conn);
        // Sabotage a statement late in v6 (the play-count reset)
        conn.execute_batch("DROP TABLE aurora_ext").unwrap();

        let result = run_migrations(&conn);
        assert!(result.is_err(), "v6 must fail when aurora_ext is missing");
        assert_eq!(user_version(&conn), 5, "a failed v6 must leave the DB at v5");
        assert!(
            !column_exists(&conn, "songs", "year"),
            "earlier v6 statements must be rolled back"
        );
        assert!(!table_exists(&conn, "play_events"));
        // The connection is usable afterwards (no dangling transaction)
        conn.execute_batch("INSERT INTO tags (name, created_at) VALUES ('after', 'x')")
            .unwrap();
    }

    /// A db name so long that the backup is writable nowhere: the database
    /// and its -wal fit, the temporary backup name does not. The limit is 255
    /// bytes a name, and for SQLite on Windows 259 characters a path.
    fn v5_file_unbackupable(dir: &std::path::Path) -> std::path::PathBuf {
        unbackupable(dir, v5_file(dir))
    }

    /// `db` renamed so that it still opens and no backup can be written beside it.
    fn unbackupable(dir: &std::path::Path, db: std::path::PathBuf) -> std::path::PathBuf {
        let len = if cfg!(windows) { 244 - dir.as_os_str().len() } else { 240 };
        let long = dir.join(format!("{}.db", "a".repeat(len)));
        std::fs::rename(db, &long).unwrap();
        long
    }

    fn backup_name(db_path: &std::path::Path, n: u32) -> std::path::PathBuf {
        let mut name = db_path.as_os_str().to_os_string();
        name.push(if n == 1 { ".pre-v6.bak".to_string() } else { format!(".pre-v6.{n}.bak") });
        name.into()
    }

    fn assert_good_v5_backup(path: &std::path::Path) {
        let b = Connection::open(path).unwrap();
        assert_eq!(user_version(&b), 5, "{}", path.display());
        assert_eq!(count(&b, "songs"), 1, "{}", path.display());
    }

    /// A real v5 backup of `db_path`, at `bak`.
    fn copy_v5(db_path: &std::path::Path, bak: &std::path::Path) {
        Connection::open(db_path)
            .unwrap()
            .execute("VACUUM INTO ?1", [bak.to_str().unwrap()])
            .unwrap();
    }

    fn set_mtime(path: &std::path::Path, t: std::time::SystemTime) {
        std::fs::File::options().write(true).open(path).unwrap().set_modified(t).unwrap();
    }

    fn dir_names(dir: &std::path::Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    /// Open `db_path` (v5) with `existing` already under the backup name: the
    /// file must be left alone and a good backup written beside it.
    fn assert_rejected_backup(db_path: &std::path::Path) {
        let bak = backup_name(db_path, 1);
        let before = std::fs::read(&bak).unwrap();
        let conn = crate::db::open_and_migrate(db_path).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        assert_eq!(std::fs::read(&bak).unwrap(), before, "existing file must be untouched");
        assert_good_v5_backup(&backup_name(db_path, 2));
    }

    #[test]
    fn test_backup_rejects_an_empty_existing_file() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        std::fs::write(backup_name(&db_path, 1), b"").unwrap();
        assert_rejected_backup(&db_path);
    }

    #[test]
    fn test_backup_rejects_a_corrupt_existing_file() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        std::fs::write(backup_name(&db_path, 1), b"earlier backup, but not a database").unwrap();
        assert_rejected_backup(&db_path);
    }

    #[test]
    fn test_backup_rejects_an_existing_v6_file() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        drop(crate::db::open_and_migrate(&backup_name(&db_path, 1)).unwrap());
        assert_rejected_backup(&db_path);
    }

    #[test]
    fn test_backup_rejects_a_stale_valid_file() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        let bak = backup_name(&db_path, 1);
        copy_v5(&db_path, &bak);
        set_mtime(&bak, std::time::SystemTime::now() - std::time::Duration::from_secs(3600));
        assert_rejected_backup(&db_path);
    }

    #[test]
    fn test_backup_reuses_a_fresh_valid_file() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        let bak = backup_name(&db_path, 1);
        copy_v5(&db_path, &bak);
        set_mtime(&bak, std::time::SystemTime::now() + std::time::Duration::from_secs(60));
        let before = std::fs::read(&bak).unwrap();

        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        assert_eq!(std::fs::read(&bak).unwrap(), before);
        assert!(!backup_name(&db_path, 2).exists(), "a good backup is not duplicated");
    }

    #[test]
    fn test_two_connections_racing_publish_only_v5_backups() {
        for _ in 0..25 {
            let tmp = tempfile::tempdir().unwrap();
            let db_path = v5_file(tmp.path());
            let gate = std::sync::Barrier::new(2);
            let results: Vec<bool> = std::thread::scope(|s| {
                let run = || {
                    gate.wait();
                    crate::db::open_and_migrate(&db_path).is_ok()
                };
                let (a, b) = (s.spawn(run), s.spawn(run));
                vec![a.join().unwrap(), b.join().unwrap()]
            });
            assert!(results.contains(&true));
            let baks: Vec<_> = dir_names(tmp.path()).into_iter().filter(|n| n.contains(".pre-v6")).collect();
            assert!(!baks.is_empty());
            for name in baks {
                assert!(name.ends_with(".bak"), "leftover {name}");
                assert_good_v5_backup(&tmp.path().join(name));
            }
        }
    }

    /// The database was migrated between the version check and the copy: the
    /// v6 copy must not be published.
    #[test]
    fn test_copy_of_an_already_migrated_database_is_discarded() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        let conn = Connection::open(&db_path).unwrap();
        run_migrations_to(&conn, CURRENT_VERSION).unwrap();

        crate::db::write_backup(&conn, &db_path, 6).unwrap();
        assert!(!dir_names(tmp.path()).iter().any(|n| n.contains(".pre-v6")));
    }

    #[test]
    fn test_backup_failure_aborts_without_migrating() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file_unbackupable(tmp.path());

        for _ in 0..2 {
            let err = crate::db::open_and_migrate(&db_path)
                .expect_err("open must fail when the backup cannot be written");
            assert!(err.to_string().contains("backup"), "unexpected error: {err:#}");
            assert!(
                !dir_names(tmp.path()).iter().any(|n| n.contains(".pre-v6")),
                "a failed backup must leave nothing behind"
            );
        }

        let conn = Connection::open(&db_path).unwrap();
        assert_eq!(user_version(&conn), 5, "DB must not be migrated without a backup");
        let pc: i64 = conn
            .query_row("SELECT play_count FROM aurora_ext WHERE song_id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pc, 7);
    }

    /// A partial temp file from an interrupted backup is never published.
    #[test]
    fn test_leftover_partial_backup_temp_is_ignored() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        let mut tmp_target = backup_name(&db_path, 1).into_os_string();
        tmp_target.push(".tmp");
        std::fs::write(&tmp_target, b"partial garbage").unwrap();

        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        assert_eq!(user_version(&conn), CURRENT_VERSION);
        assert_good_v5_backup(&backup_name(&db_path, 1));
    }

    /// Copies cut off long ago go; one that may still be written stays.
    #[test]
    fn copies_that_were_cut_off_go_with_the_next_upgrade() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        let beside = |ending: &str| {
            let mut name = db_path.as_os_str().to_os_string();
            name.push(ending);
            let path = std::path::PathBuf::from(name);
            std::fs::write(&path, b"half").unwrap();
            path
        };
        let (old, young, other) = (beside(".pre-v9.bak.77-0.tmp"), beside(".pre-v9.bak.78-0.tmp"), beside(".tmp"));
        let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60);
        for file in [&old, &other] {
            std::fs::File::options().write(true).open(file).unwrap().set_modified(long_ago).unwrap();
        }
        drop(crate::db::open_and_migrate(&db_path).unwrap());
        assert!(!old.exists() && young.exists() && other.exists());
    }

    /// Review M1: a pre-versioning database (user_version 0) that already
    /// holds a library is backed up too; an empty file is not.
    #[test]
    fn test_unversioned_database_with_data_is_backed_up() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = v5_file(tmp.path());
        Connection::open(&db_path)
            .unwrap()
            .pragma_update(None, "user_version", 0)
            .unwrap();
        drop(crate::db::open_and_migrate(&db_path).unwrap());
        assert!(crate::db::pre_v6_backup_path(&db_path).is_file());

        let empty = tmp.path().join("empty.db");
        std::fs::write(&empty, b"").unwrap();
        drop(crate::db::open_and_migrate(&empty).unwrap());
        assert!(!crate::db::pre_v6_backup_path(&empty).exists());
    }

    /// Review L1: if another connection finished v6 while this one waited for
    /// the write lock, v6 must not run again (it would reset play counts).
    #[test]
    fn test_v6_is_not_reapplied_after_a_concurrent_upgrade() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("test.db");
        let a = Connection::open(&db_path).unwrap();
        build_v5(&a);
        seed_v5_rows(&a);
        let b = Connection::open(&db_path).unwrap();
        // b read version 5 before a upgraded
        run_migrations(&a).unwrap();
        a.execute_batch("UPDATE aurora_ext SET play_count = 9 WHERE song_id = 1")
            .unwrap();
        apply_atomically(&b, &MIGRATIONS[5]).unwrap();
        let pc: i64 = b
            .query_row("SELECT play_count FROM aurora_ext WHERE song_id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pc, 9, "a second v6 must not reset counts recorded after the first");
    }

    /// Newer than the database and sound, but a copy of another library.
    #[test]
    fn test_backup_rejects_a_copy_of_another_library() {
        for more in [
            "INSERT INTO songs (title, artist, created_at, updated_at) VALUES ('Other', 'O', 'x', 'x')",
            "INSERT INTO playlists (name, created_at, updated_at) VALUES ('Other', 'x', 'x')",
            "DELETE FROM songs; INSERT INTO songs (title, artist, created_at, updated_at) VALUES ('Other', 'O', 'x', 'x')",
        ] {
            let (tmp, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            let db_path = v5_file(tmp.path());
            let other_path = v5_file(other.path());
            Connection::open(&other_path).unwrap().execute_batch(more).unwrap();
            let bak = backup_name(&db_path, 1);
            copy_v5(&other_path, &bak);
            set_mtime(&bak, std::time::SystemTime::now() + std::time::Duration::from_secs(60));
            assert_rejected_backup(&db_path);
        }
    }
}
