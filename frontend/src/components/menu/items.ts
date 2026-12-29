import { device, onAndroid } from "@/lib/android"
import type { About, Item, ItemId, Keeping, Target } from "@/lib/menuTarget"

const LABELS: Record<ItemId, string> = {
  play: "Play",
  next: "Play next",
  queue: "Add to queue",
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
      if (t.guest) return [t.count ? PLAY : [], [!!t.count && "addToLibrary", t.choose && "choose"]]
      const one = t.count === 1
      return [
        PLAY,
        COLLECT,
        one ? places(t, t.onAlbumPage) : [],
        ["edit", one && t.trim && t.local && "trim"],
        [t.removeFromPlaylist && "removeFromPlaylist"],
        [!t.server && "deleteSongs"],
      ]
    }
    case "queue":
      return [
        ["play", !t.current && "next"],
        [t.up && "moveUp", t.down && "moveDown"],
        t.guest ? ["addToLibrary"] : COLLECT,
        t.guest ? [] : [t.show && "show", ...places(t)],
        [!t.guest && "edit"],
        [!t.current && "removeFromQueue"],
        [!t.server && !t.guest && "deleteSongs"],
      ]
    case "album":
      return [PLAY, COLLECT, places(t, t.onAlbumPage), keeping(t)]
    case "folder":
      return [PLAY, COLLECT, ["folder", "makePlaylists"]]
    case "playlist":
      return [
        // the window of a phone saves no files
        t.count > 0 || t.music.toPlay ? PLAY : [], t.count > 0 ? COLLECT : [],
        ["edit", !!t.missing && !onAndroid && "saveMissing"], keeping(t), ["delete"],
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
