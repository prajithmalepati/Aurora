/* The list a queue was started from, and whether the playing song can be shown there. */
import { folderOf } from "@/components/menu/folderOf"
import type { Song } from "@/types"

export type PlayPlace =
  | { kind: "playlist"; id: number }
  | { kind: "smart"; id: number }
  | { kind: "album"; name: string; by?: string | null }
  | { kind: "folder"; path: string }

export type ListPlace = PlayPlace | { kind: "all-songs" }

const ALL: ListPlace = { kind: "all-songs" }

/** Where to show `song`; null where the list it plays from is gone. `from` is unset for a playlist and for the library. */
export function listOf(
  song: Song,
  from: PlayPlace | null,
  playlistId: number | null,
  there: { playlist: (id: number) => boolean; smart: (id: number) => boolean },
): ListPlace | null {
  const place: PlayPlace | null = from ?? (playlistId === null ? null : { kind: "playlist", id: playlistId })
  switch (place?.kind) {
    case "playlist":
      return there.playlist(place.id) ? place : null
    case "smart":
      return there.smart(place.id) ? place : null
    // a song put into the queue by hand is not of the album or folder that was played
    case "album":
      return song.album === place.name ? place : ALL
    case "folder": {
      const folder = song.file_path ? folderOf(song.file_path) : null
      return folder && `${folder}/`.startsWith(`${place.path.replace(/\/$/, "")}/`) ? place : ALL
    }
    default:
      return ALL
  }
}

/** What was kept with the queue, which is not to be trusted. */
export function readPlace(kept: unknown): PlayPlace | null {
  const p = kept as Partial<Record<"kind" | "id" | "name" | "by" | "path", unknown>> | null | undefined
  if ((p?.kind === "playlist" || p?.kind === "smart") && typeof p.id === "number") return { kind: p.kind, id: p.id }
  if (p?.kind === "album" && typeof p.name === "string") {
    return { kind: "album", name: p.name, by: typeof p.by === "string" ? p.by : null }
  }
  return p?.kind === "folder" && typeof p.path === "string" ? { kind: "folder", path: p.path } : null
}
