/* Songs from YouTube that are saved as files once they have played, and so play without a connection or yt-dlp. */
import { create } from "zustand"
import { api } from "@/lib/api"
import { comesWithAurora } from "@/lib/songSource"
import { useAddonStore } from "@/stores/addonStore"
import { usePlayerStore } from "@/stores/playerStore"
import type { ApiResponse } from "@/types"

interface PlayedStatus {
  on: boolean
  songs: number
  bytes: number
  /** in bytes, for these and the kept lists together; null is no limit */
  limit: number | null
  /** there is no room for another song */
  full: boolean
  /** the ids of the saved songs in the library */
  here: number[]
  /** where they are */
  folder: string
  /** false while the drive of the folder is away */
  reachable: boolean
}

interface Played {
  status: PlayedStatus | null
  /** the ids of the saved songs */
  here: ReadonlySet<number>
}

export const usePlayed = create<Played>(() => ({ status: null, here: new Set() }))

const show = (status: PlayedStatus) => usePlayed.setState({ status, here: new Set(status.here) })

export async function lookAtPlayed(): Promise<void> {
  try {
    show((await api.get<ApiResponse<PlayedStatus>>("/kept/played")).data)
  } catch {
    // the app works without it, and the next look may do better
  }
}

/** Switched off, no more are saved. Throws when that could not be done. */
export async function keepPlayed(on: boolean): Promise<void> {
  try {
    show((await api.put<ApiResponse<PlayedStatus>>("/kept/played", { on })).data)
  } catch (e) {
    await lookAtPlayed()
    throw e
  }
}

/** Aurora's folder for these songs is made in `path` from now on, and the files move there. Throws when they cannot. */
export async function movePlayed(path: string): Promise<void> {
  show((await api.put<ApiResponse<PlayedStatus>>("/kept/played/place", { path })).data)
}

/** Reads it when YouTube is switched, and after each song from there. */
export function followPlayed(): () => void {
  const sources = () => useAddonStore.getState().addons.filter((a) => a.built_in && a.enabled).map((a) => a.id).join()
  let had = ""
  const look = () => {
    const now = sources()
    if (now === had) return
    had = now
    if (now) void lookAtPlayed()
  }
  const stops = [
    useAddonStore.subscribe(look),
    usePlayerStore.subscribe((s, was) => {
      if (s.currentSong?.id !== was.currentSong?.id && comesWithAurora(was.currentSong?.source) && usePlayed.getState().status?.on) void lookAtPlayed()
    }),
  ]
  look()
  return () => stops.forEach((stop) => stop())
}
