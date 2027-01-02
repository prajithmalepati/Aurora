/** Which playlists a scan makes. */
export type PlaylistMode = "none" | "one" | "folders"

/** More folders than this and a playlist for each would bury the sidebar. */
const MANY_FOLDERS = 50

export interface SongFolders {
  /** that directly hold songs */
  folders: number
  /** of them, those that lie in a folder of their own, as an album lies in its artist's */
  nested: number
}

/** The choice made, else one playlist per folder where that is sensible. Music sorted by artist and album has its
 *  albums already: playlists of the same names would only repeat them. */
export function playlistMode(chosen: PlaylistMode | null, found: SongFolders | null): PlaylistMode {
  if (chosen) return chosen
  if (!found || found.folders < 2 || found.folders > MANY_FOLDERS) return "none"
  return found.nested * 2 > found.folders ? "none" : "folders"
}

/** Body of POST /scan/stream. */
export interface ScanRequest {
  folder_path: string
  playlist_name?: string
  folder_playlists?: boolean
}

export function scanRequest(
  form: { folderPath: string; playlistName: string },
  mode: PlaylistMode,
): ScanRequest {
  return {
    folder_path: form.folderPath.trim(),
    playlist_name: mode === "one" ? form.playlistName.trim() || undefined : undefined,
    folder_playlists: mode === "folders" || undefined,
  }
}
