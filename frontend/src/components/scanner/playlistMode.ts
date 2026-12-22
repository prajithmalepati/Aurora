/** Which playlists a scan makes. */
export type PlaylistMode = "none" | "one" | "folders"

/** More folders than this and a playlist for each would bury the sidebar. */
const MANY_FOLDERS = 50

/** The choice made, else one playlist per folder where that is sensible. */
export function playlistMode(chosen: PlaylistMode | null, folders: number | null): PlaylistMode {
  if (chosen) return chosen
  return folders !== null && folders >= 2 && folders <= MANY_FOLDERS ? "folders" : "none"
}

/** Body of POST /scan/stream. */
export interface ScanRequest {
  folder_path: string
  playlist_name?: string
  folder_playlists?: boolean
  import_genre_as_tags?: boolean
}

export function scanRequest(
  form: { folderPath: string; playlistName: string; importGenreTags: boolean },
  mode: PlaylistMode,
): ScanRequest {
  return {
    folder_path: form.folderPath.trim(),
    playlist_name: mode === "one" ? form.playlistName.trim() || undefined : undefined,
    folder_playlists: mode === "folders" || undefined,
    import_genre_as_tags: form.importGenreTags || undefined,
  }
}
