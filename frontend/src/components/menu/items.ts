import { device, onAndroid } from "@/lib/android"
import { displayArtist } from "@/lib/displayArtist"
import type { About, Item, ItemId, Keeping, Target } from "@/lib/menuTarget"
import type { Song } from "@/types"

const LABELS: Record<ItemId, string> = {
  play: "Play",
  next: "Play next",
  queue: "Add to queue",
  similar: "Play similar songs",
  addToLibrary: "Add to library",
  choose: "Choose on YouTube…",
  playlists: "Add to playlist",
  tags: "Tags",
  album: "Go to album",
  artist: "Go to artist",
  folder: "Show folder",
  makePlaylists: "Make playlists",
  edit: "Edit details",
  saveMissing: "Save missing songs as a list",
  editInMix: "Edit in Mix",
  rename: "Rename",
  trim: "Trim",
  removeFromPlaylist: "Remove from this playlist",
  removeFromQueue: "Remove from the queue",
  moveUp: "Move up",
  moveDown: "Move down",
  show: "Show in list",
  delete: "Delete",
  deleteSongs: "Delete from library",
  keep: `Keep on this ${device}`,
  unkeep: "Stop keeping",
  reset: "Reset",
}

const item = (id: ItemId): Item => ({
  id,
  label: LABELS[id],
  submenu: id === "playlists" || id === "tags" || undefined,
  danger: id === "delete" || id === "deleteSongs" || undefined,
})

const keeping = ({ keep }: Keeping): Wanted[] => [keep === "offer" && "keep", keep === "kept" && "unkeep"]

type Wanted = ItemId | false | null | undefined | ""

const places = (about: About, onAlbumPage?: boolean): Wanted[] => [
  about.album && !onAlbumPage && "album",
  about.artist && "artist",
  about.local && "folder",
]

const PLAY: Wanted[] = ["play", "next", "queue"]
const COLLECT: Wanted[] = ["playlists", "tags"]

function groups(t: Target): Wanted[][] {
  switch (t.kind) {
    case "songs": {
      if (t.guest) return [PLAY, ["addToLibrary", t.similar && "similar"]]
      const one = t.count === 1
      return [
        PLAY,
        COLLECT,
        [
          one && t.similar && "similar",
          ...(one ? places(t, t.onAlbumPage) : []),
          "edit", one && t.online && "choose", one && t.trim && t.local && "trim",
          t.removeFromPlaylist && "removeFromPlaylist",
        ],
        [!t.server && "deleteSongs"],
      ]
    }
    case "queue":
      return [
        ["play", !t.current && "next"],
        t.guest ? ["addToLibrary", t.similar && "similar"] : COLLECT,
        t.guest ? [] : [t.similar && "similar", t.show && "show", ...places(t), "edit"],
        [t.up && "moveUp", t.down && "moveDown", !t.current && "removeFromQueue"],
        [!t.server && !t.guest && "deleteSongs"],
      ]
    case "album":
      return [PLAY, COLLECT, [...places(t, t.onAlbumPage), ...keeping(t)]]
    case "folder":
      return [PLAY, COLLECT, ["folder", "makePlaylists"]]
    case "playlist":
      return [
        // the window of a phone saves no files
        t.count > 0 ? PLAY : [], t.count > 0 ? COLLECT : [],
        ["edit", !!t.missing && !onAndroid && "saveMissing", ...keeping(t)], ["delete"],
      ]
    case "smart":
      return [PLAY, COLLECT, ["editInMix", "rename"], ["delete"]]
    case "tag":
      return [PLAY, ["playlists"], ["delete"]]
    case "artist":
      return [PLAY, COLLECT, ["artist"]]
    case "setting":
      return [[t.changed && "reset"]]
  }
}

/** What the menu offers for `target`, in groups; empty ones are left out. */
export function itemsFor(target: Target): Item[][] {
  return groups(target)
    .map((group) => group.filter((id): id is ItemId => !!id).map(item))
    .filter((group) => group.length > 0)
}

/** "3 songs" above the menu, where it works on several at once. */
export const headingFor = (target: Target) =>
  target.kind === "songs" && target.count > 1 ? `${target.count} songs` : null

const plural = (n: number) => `${n} song${n === 1 ? "" : "s"}`
const lastOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** What stands at the top of the menu: the name of what it is about, and a line that says more. */
export function headOf(target: Exclude<Target, { kind: "setting" }>, song?: Song): { name: string; line?: string } {
  switch (target.kind) {
    case "songs":
      if (target.count > 1) return { name: plural(target.count) }
      return song ? { name: song.title, line: displayArtist(song) } : { name: target.album ?? "", line: target.artist ?? undefined }
    case "queue":
      return song ? { name: song.title, line: displayArtist(song) } : { name: "" }
    case "album":
      return { name: target.name, line: target.albumBy ?? undefined }
    case "playlist":
      return { name: target.name, line: plural(target.count) }
    case "smart":
      return { name: target.sp.name, line: "Smart playlist" }
    case "folder":
      return { name: lastOf(target.path), line: "Folder" }
    case "tag":
      return { name: target.name, line: "Tag" }
    case "artist":
      return { name: target.name, line: "Artist" }
  }
}
