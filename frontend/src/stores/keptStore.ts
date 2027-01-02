/* The lists kept on this computer: songs of a server or cloud storage that play without it. */
import { create } from "zustand"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useServerStore } from "@/stores/serverStore"
import type { ApiResponse } from "@/types"
import { device } from "@/lib/android"

export interface KeptList {
  id: number
  playlist_id: number | null
  album: string | null
  album_artist: string
  /** its songs of servers, and how many of them are here */
  songs: number
  kept: number
}

export type KeptStop = "limit" | "disk_full" | "folder" | "sign_in" | "unreachable"

export interface KeptStatus {
  lists: KeptList[]
  /** the songs of these lists that have a whole copy here */
  here: number[]
  bytes: number
  /** in bytes; null is no limit */
  limit: number | null
  /** songs still to come */
  left: number
  stopped: KeptStop | null
}

/** What can be kept: the lists that have songs of a server. */
export interface KeptOffer {
  playlists: number[]
  albums: { album: string; album_artist: string }[]
}

/** A playlist by its id, or an album by its name and the artist it goes by. */
export type Which = { playlist: number } | { album: string; artist?: string | null }

const NONE: KeptOffer = { playlists: [], albums: [] }

/** The album of that name and artist, else the only one of that name: a song may name another artist than the wall. */
function album<T extends { album: string | null; album_artist: string }>(all: T[], which: { album: string; artist?: string | null }): T | undefined {
  const named = all.filter((a) => a.album === which.album)
  return named.find((a) => a.album_artist === which.artist) ?? (named.length === 1 ? named[0] : undefined)
}

export function keptList(status: KeptStatus | null, offer: KeptOffer, which: Which): KeptList | undefined {
  if (!status) return undefined
  if ("playlist" in which) return status.lists.find((l) => l.playlist_id === which.playlist)
  // which album is meant is said by what there is, not by what is kept: another one of that name may be
  const meant = album(offer.albums, which)
  return meant && status.lists.find((l) => l.album === meant.album && l.album_artist === meant.album_artist)
}

/** Whether Aurora's own engine may find a copy of this song here. The shell looks again when it opens it. */
export function isHere(songId: number): boolean {
  return useKept.getState().status?.here.includes(songId) ?? false
}

/** What a menu offers for a list: to keep it, to stop keeping it, or nothing. */
export function keepingOf(which: Which): "offer" | "kept" | undefined {
  const { status, offer } = useKept.getState()
  if (keptList(status, offer, which)) return "kept"
  const can = "playlist" in which ? offer.playlists.includes(which.playlist) : !!album(offer.albums, which)
  return status && can ? "offer" : undefined
}

interface KeptState {
  status: KeptStatus | null
  offer: KeptOffer
  /** Reads how far the lists are, and with `offer` which ones could be kept. */
  refresh: (offer?: boolean) => Promise<void>
  keep: (which: Which, name: string) => Promise<void>
  stop: (which: Which, name: string) => Promise<void>
  setLimit: (gb: number | null) => Promise<void>
}

export const useKept = create<KeptState>((set, get) => {
  const change = async (send: () => Promise<ApiResponse<KeptStatus>>) => {
    set({ status: (await send()).data })
    lookSoon()
  }
  return {
    status: null,
    offer: NONE,

    refresh: async (offer = false) => {
      try {
        const [status, can] = await Promise.all([
          api.get<ApiResponse<KeptStatus>>("/kept"),
          offer ? api.get<ApiResponse<KeptOffer>>("/kept/offer") : null,
        ])
        set({ status: status.data, ...(can && { offer: can.data }) })
      } catch {
        // the app works without it, and the next look may do better
      }
      lookSoon()
    },

    keep: async (which, name) => {
      const meant = "playlist" in which ? undefined : album(get().offer.albums, which)
      await change(() => api.post("/kept", "playlist" in which ? { playlist_id: which.playlist } : meant))
      toast.success(`Songs of "${name}" are being kept on this ${device}`)
    },

    stop: async (which, name) => {
      const list = keptList(get().status, get().offer, which)
      if (!list) return
      await change(() => api.delete(`/kept/${list.id}`))
      toast.success(`"${name}" is no longer kept on this ${device}`)
    },

    setLimit: async (gb) => {
      try {
        await change(() => api.put("/kept/limit", { gb }))
      } catch (e) {
        toast.error(errorMessage(e) ?? "The limit could not be saved")
      }
    },
  }
})

let timer: ReturnType<typeof setTimeout> | undefined

/** How long until the numbers are worth reading again; null while nothing moves. */
export function nextLook(status: KeptStatus | null): number | null {
  if (!status?.lists.length) return null
  if (status.stopped) return 15_000
  return status.left > 0 || status.lists.some((l) => l.kept < l.songs) ? 2_000 : null
}

function lookSoon() {
  clearTimeout(timer)
  const wait = nextLook(useKept.getState().status)
  if (wait !== null) timer = setTimeout(() => void useKept.getState().refresh(), wait)
}

/** Reads them whenever playlists or servers have changed. Without a server nothing is asked. */
export function followKept(): () => void {
  let soon: ReturnType<typeof setTimeout> | undefined
  const look = () => {
    if (!useServerStore.getState().servers.length) {
      clearTimeout(timer)
      if (useKept.getState().status) useKept.setState({ status: null, offer: NONE })
      return
    }
    clearTimeout(soon)
    soon = setTimeout(() => void useKept.getState().refresh(true), 500)
  }
  const stops = [
    useServerStore.subscribe((s, was) => void (s.servers !== was.servers && look())),
    usePlaylistStore.subscribe((s, was) => void (s.playlists !== was.playlists && look())),
  ]
  look()
  return () => {
    clearTimeout(soon)
    clearTimeout(timer)
    for (const stop of stops) stop()
  }
}
