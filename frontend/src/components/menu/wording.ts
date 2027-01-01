/* What the questions before deleting say. */
import type { Song } from "@/types"
import type { MenuDialog } from "@/stores/menuStore"

/** A file stays where it is, and the next look at its folder finds it again. */
function rest(songs: Song[]): string {
  if (!songs.some((s) => s.file_path && !s.source.startsWith("addon:"))) return "Files on disk are not touched. This cannot be undone."
  return songs.length === 1
    ? "Its file stays on disk, so the next look at its folder brings it back as a new song."
    : "Files stay on disk, so the next look at their folders brings them back as new songs."
}

/** What a playlist leaves behind when it is deleted. */
export const restOfList = (online?: boolean) =>
  online
    ? "Its songs stay in your library. Only songs from YouTube that came with it, and that you never played, tagged or edited, go too. This cannot be undone."
    : "Its songs stay in your library. This cannot be undone."

export type Question = Exclude<MenuDialog, { kind: "edit-song" | "lyrics" | "rename-smart" }>

export function wording(q: Question): { title: string; text: string } {
  switch (q.kind) {
    case "delete-songs":
      return {
        title: q.songs.length === 1 ? `Delete "${q.songs[0].title}"?` : `Delete ${q.songs.length} songs?`,
        text: `${q.songs.length === 1 ? "The song leaves" : "The songs leave"} your library, playlists and tags. ${rest(q.songs)}`,
      }
    case "delete-playlist":
      return { title: `Delete playlist "${q.name}"?`, text: restOfList(q.online) }
    case "delete-smart":
      return { title: `Delete smart playlist "${q.sp.name}"?`, text: "Its songs stay in your library. This cannot be undone." }
    case "delete-tag":
      return {
        title: `Delete tag "${q.name}"?`,
        text: `It is taken off ${q.count} song${q.count === 1 ? "" : "s"}. The songs stay. This cannot be undone.`,
      }
  }
}
