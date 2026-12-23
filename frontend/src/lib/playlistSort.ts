export type PlaylistSortField = "position" | "title" | "artist" | "album" | "duration" | "file_format" | "created_at"
export type SortOrder = "asc" | "desc"

export interface Sortable {
  title: string
  artist: string
  album: string | null
  duration: number | null
  file_format?: string | null
  created_at?: string
}

/**
 * Sort playlist songs by the given field and order.
 *
 * For "position" the input array is returned as-is (no copy) — this
 * preserves the server-provided manual ordering and avoids an
 * unnecessary clone.
 *
 * Null/empty string values sort as "" which is less than any
 * non-empty string, so they naturally sort to the beginning in
 * ascending order and the end in descending order.
 */
export function sortPlaylistSongs<T extends Sortable>(
  songs: T[],
  sortField: PlaylistSortField,
  sortOrder: SortOrder,
): T[] {
  if (sortField === "position") return songs
  return [...songs].sort((a, b) => {
    let va: string | number = ""
    let vb: string | number = ""
    if (sortField === "title")        { va = a.title.toLowerCase();                vb = b.title.toLowerCase() }
    if (sortField === "artist")       { va = (a.artist ?? "").toLowerCase();       vb = (b.artist ?? "").toLowerCase() }
    if (sortField === "album")        { va = (a.album ?? "").toLowerCase();        vb = (b.album ?? "").toLowerCase() }
    if (sortField === "duration")     { va = a.duration ?? 0;                      vb = b.duration ?? 0 }
    if (sortField === "file_format")  { va = (a.file_format ?? "").toLowerCase();  vb = (b.file_format ?? "").toLowerCase() }
    if (sortField === "created_at")   { va = a.created_at ?? "";                   vb = b.created_at ?? "" }
    if (va < vb) return sortOrder === "asc" ? -1 : 1
    if (va > vb) return sortOrder === "asc" ? 1 : -1
    return 0
  })
}
