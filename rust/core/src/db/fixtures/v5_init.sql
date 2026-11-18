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
    artwork_url             TEXT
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
    dominant_color_2    TEXT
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
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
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

CREATE TABLE IF NOT EXISTS smart_playlist_definitions (
    playlist_id INTEGER PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
    query       TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
