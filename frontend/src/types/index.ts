export interface Song {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  file_path: string | null
  file_format?: string | null
  album_art_path?: string | null
  source: string
  external_id?: string | null
  artists?: string[] | null
  featured_artists?: string[] | null
  start_time_ms?: number
  end_time_ms?: number
  tags: string[]
  playlists: PlaylistRef[]
  created_at: string
  updated_at: string
  bitrate?: number | null
  sample_rate?: number | null
  bit_depth?: number | null
  file_size?: number | null
  waveform_peaks?: number[] | null
  dominant_color?: string | null
  dominant_color_2?: string | null
  replaygain_track_gain?: number | null
  replaygain_track_peak?: number | null
  replaygain_album_gain?: number | null
  replaygain_album_peak?: number | null
  stream_url?: string | null
  stream_url_expires_at?: string | null
  artwork_url?: string | null
  /** Tag metadata read from the file (v2.1). */
  year?: number | null
  genre?: string | null
  track_number?: number | null
  disc_number?: number | null
  album_artist?: string | null
  /** Something was typed for it in "Edit details". */
  edited?: boolean
  /** Its file is gone, or its server no longer has it. */
  missing?: boolean
  /** Counted listens (listen threshold) and the last one (v2.1). */
  play_count?: number
  last_played_at?: string | null
}
export interface Playlist {
  id: number
  name: string
  color: string | null
  emoji: string | null
  image_url: string | null
  crossfade_enabled: number | null
  crossfade_duration_s: number | null
  /** its own shape of the fade; absent: the one in Settings */
  crossfade_curve?: "linear" | "equalpower" | "overlap" | "lagged" | null
  song_count: number
  /** its lines that have no song yet; absent: none */
  waiting_count?: number
  dominant_color?: string | null
  dominant_color_2?: string | null
  created_at: string
  updated_at: string
}

export interface PlaylistRef {
  id: number
  name: string
}

export interface PlaylistDetail extends Playlist {
  songs: PlaylistSong[]
  waiting?: WaitingSong[]
}

/** A waiting row that was removed, as the server handed it out: what puts it back. */
export type RemovedWaiting = Pick<WaitingSong, "position" | "title"> & Record<string, unknown>

/** A line of a playlist whose song is not in the library. `position` counts songs and these rows together. */
export interface WaitingSong {
  id: number
  position: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  file_path?: null
  /** a song that may be the one */
  maybe: Pick<PlaylistSong, "id" | "title" | "artist" | "album" | "duration"> | null
}

export interface PlaylistSong {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  file_path: string | null
  file_format?: string | null
  album_art_path?: string | null
  source: string
  /** the cover of a song that has no file's */
  artwork_url?: string | null
  artists?: string[] | null
  featured_artists?: string[] | null
  start_time_ms?: number
  end_time_ms?: number
  /** Its file is gone, or its server no longer has it. */
  missing?: boolean
  tags: string[]
  position: number
  bitrate?: number | null
  sample_rate?: number | null
  bit_depth?: number | null
  file_size?: number | null
  waveform_peaks?: number[] | null
  dominant_color?: string | null
  dominant_color_2?: string | null
  replaygain_track_gain?: number | null
  replaygain_track_peak?: number | null
  replaygain_album_gain?: number | null
  replaygain_album_peak?: number | null
  /** Tag metadata read from the file (v2.1). */
  year?: number | null
  genre?: string | null
  track_number?: number | null
  disc_number?: number | null
  album_artist?: string | null
  /** Counted listens (listen threshold) and the last one (v2.1). */
  play_count?: number
  last_played_at?: string | null
}
export interface Tag {
  id: number
  name: string
  song_count: number
  created_at: string
}

export interface FilterResult {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  file_path: string | null
  file_format?: string | null
  album_art_path?: string | null
  source: string
  artists?: string[] | null
  featured_artists?: string[] | null
  tags: string[]
  playlists: PlaylistRef[]
  created_at: string
  updated_at: string
  bitrate?: number | null
  sample_rate?: number | null
  bit_depth?: number | null
  file_size?: number | null
  waveform_peaks?: number[] | null
  dominant_color?: string | null
  dominant_color_2?: string | null
  replaygain_track_gain?: number | null
  replaygain_track_peak?: number | null
  replaygain_album_gain?: number | null
  replaygain_album_peak?: number | null
}
export interface ScanResult {
  scanned: number
  /** new, found again and read again */
  imported: number
  /** songs the library did not have */
  new_songs?: number
  /** songs found again at another path */
  moved?: number
  replaced: number
  skipped: number
  skipped_exact: number
  skipped_same_format: number
  skipped_lower_quality: number
  errors: { file: string; error: string }[]
  art_extracted: number
  playlists_created: number
}

export interface AlbumInfo {
  album_name: string
  album_artist: string
  song_count: number
  total_duration: number
  cover_art_path: string | null
  dominant_color: string | null
  /** the latest of its songs' years */
  year: number | null
  /** when the newest of its songs came into the library */
  added: string | null
  /** set for an album of a server that has no file's cover */
  source?: string
  artwork_url?: string
}

export interface AlbumDetail {
  album_name: string
  /** the artist the wall names it with; only where one was asked for */
  album_artist?: string | null
  songs: Song[]
}

export interface ApiResponse<T> {
  data: T
  message: string
  meta?: {
    total?: number
    query?: string
    [key: string]: unknown
  }
}

export interface FolderNode {
  name: string
  path: string
  song_count: number
  subfolders?: FolderNode[]
}

export interface FolderTreeResponse {
  data: { folders: FolderNode[] }
  meta: { total_folders: number; total_songs: number }
  message: string
}

export interface FolderSongsResponse {
  data: Song[]
  meta: { total: number; path: string; recursive: boolean }
  message: string
}

export interface WatchedFolder {
  id: number
  folder_path: string
  is_active: boolean
  last_scan_at: string | null
  created_at: string
}

// ── Addon types ─────────────────────────────────────────────────────────

export interface SmartPlaylistDefinition {
  id: number
  name: string
  color: string | null
  emoji: string | null
  image_url: string | null
  query: string
  created_at: string
  updated_at: string
}

export interface Addon {
  id: string
  base_url: string
  name: string | null
  version: string | null
  enabled: boolean
  fail_count: number
  last_ok_at: string | null
  last_fail_at?: string | null
  /** on the home network, with the user's yes */
  at_home?: boolean
  /** a header is kept for it; which one is never told */
  has_key?: boolean
  /** comes with Aurora: it can be switched off, not removed */
  built_in?: boolean
  /** of a built-in one: what its popular songs can be narrowed to */
  genres?: string[]
}

/** A music server of the user's own, as `/api/servers` gives it: never with its password or key. */
export interface Server {
  id: number
  /** what it says it is: "navidrome", "gonic", "subsonic", "jellyfin" */
  kind: string
  name: string
  base_url: string
  /** asked when nobody answers at the first */
  second_url: string | null
  /** empty when it was added with an API key */
  username: string
  added_at: string
  last_sync_at: string | null
  last_error: string | null
  song_count: number
  /** those of them that were there at the last look */
  present_count: number
  /** minutes between two looks by itself; null is an hour, 0 only when asked */
  look_every: number | null
  /** songs the last look did not find and Aurora kept, until the user has decided */
  held_back: number
  syncing: boolean
  /** the saved password or key no longer gets in */
  sign_in_again: boolean
}

export interface AddonSearchTrack {
  id: string
  title: string
  artist: string
  album?: string | null
  duration?: number | null
  artworkURL?: string | null
  streamURL?: string | null
  /** set when it is in the library already */
  song_id?: number
  format?: string | null
  isrc?: string | null
}

export interface AddonSearchResponse {
  data: {
    tracks: AddonSearchTrack[]
    albums: unknown[]
    artists: unknown[]
    playlists: unknown[]
  }
  meta: { addon_id: string }
  message: string
}