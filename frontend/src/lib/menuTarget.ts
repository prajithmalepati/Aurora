import type { PlayPlace } from "@/lib/playPlace"
import type { SmartPlaylistDefinition, Song } from "@/types"

/** The songs a menu is about. `known` are those already at hand. */
export interface Music {
  known?: Song[]
  load(): Promise<Song[]>
  /** what plays, where that is more than the songs of the library */
  toPlay?(): Promise<Song[]>
  /** the playlist that playing them belongs to */
  playlistId?: number
  /** the list, where `playlistId` does not say it */
  from?: PlayPlace
}

/** What one song or album tells the menu about where it can go. */
export interface About {
  album?: string | null
  /** the artist the wall of albums names that album with */
  albumBy?: string | null
  artist?: string | null
  /** has a file, so there is a folder to show */
  local?: boolean
  /** of the user's server, which decides whether its songs stay */
  server?: boolean
  /** plays without being in the library */
  guest?: boolean
}

/** Whether the list can be kept on this computer, or is. */
export interface Keeping {
  keep?: "offer" | "kept"
}

export type Target =
  | ({
      kind: "songs"
      music: Music
      count: number
      onAlbumPage?: boolean
      play?: () => void
      removeFromPlaylist?: (songs: Song[]) => void
      trim?: () => void
      /** opens YouTube to say which song a waiting row is; with no songs where nothing plays for it */
      choose?: () => void
      /** after the songs were added to a playlist, removed or deleted */
      done?: () => void
    } & About)
  | ({ kind: "queue"; music: Music; index: number; current: boolean; up?: boolean; down?: boolean; show?: boolean } & About)
  | ({ kind: "album"; music: Music; name: string; onAlbumPage?: boolean; play?: () => void } & About & Keeping)
  | { kind: "folder"; music: Music; path: string }
  | ({ kind: "playlist"; music: Music; id: number; name: string; count: number; missing?: number } & Keeping)
  | { kind: "smart"; music: Music; sp: SmartPlaylistDefinition }
  | { kind: "tag"; music: Music; name: string }
  | { kind: "artist"; music: Music; name: string }
  | { kind: "setting"; changed: boolean; reset: () => void }

export type ItemId =
  | "play"
  | "next"
  | "queue"
  | "addToLibrary"
  | "choose"
  | "playlists"
  | "tags"
  | "album"
  | "artist"
  | "folder"
  | "makePlaylists"
  | "edit"
  | "saveMissing"
  | "editInMix"
  | "rename"
  | "trim"
  | "removeFromPlaylist"
  | "removeFromQueue"
  | "show"
  | "moveUp"
  | "moveDown"
  | "delete"
  | "deleteSongs"
  | "keep"
  | "unkeep"
  | "reset"

export interface Item {
  id: ItemId
  label: string
  /** opens a list beside the menu */
  submenu?: boolean
  danger?: boolean
}
