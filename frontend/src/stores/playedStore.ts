/* Songs from YouTube that stay on this computer once they have played, and so play without a connection or yt-dlp. */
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
  /** the ids of the kept songs, by the source they are from */
  here: Record<string, string[]>
  /** where they are */
  folder: string
  /** false while the drive of the folder is away */
  reachable: boolean
}

interface Played {
  status: PlayedStatus | null
  /** the source that has a kept song, by the song's id there; empty while that source is switched off */
  from: ReadonlyMap<string, string>
}

const NONE: ReadonlyMap<string, string> = new Map()

export const usePlayed = create<Played>(() => ({ status: null, from: NONE }))

const isOn = (id: string) => useAddonStore.getState().addons.some((a) => a.id === id && a.built_in && a.enabled)

const same = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) => a.size === b.size && [...a.keys()].every((id) => b.has(id))

function show(status: PlayedStatus) {
  const from = new Map(Object.entries(status.here).flatMap(([source, ids]) => (isOn(source) ? ids.map((id) => [id, source] as const) : [])))
  // lists hang on it: the same songs are the same map
  usePlayed.setState((was) => ({ status, from: same(was.from, from) ? was.from : from }))
}

export async function lookAtPlayed(): Promise<void> {
  try {
    show((await api.get<ApiResponse<PlayedStatus>>("/kept/played")).data)
  } catch {
    // the app works without it, and the next look may do better
  }
}

/** Switched off, the kept songs are removed. Throws when that could not be done. */
export async function keepPlayed(on: boolean): Promise<void> {
  try {
    show((await api.put<ApiResponse<PlayedStatus>>("/kept/played", { on })).data)
  } catch (e) {
    await lookAtPlayed()
    throw e
  }
}

/** Aurora's folder for these songs is made in `path` from now on, and the kept ones move there. Throws when they cannot. */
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
    else usePlayed.setState({ from: NONE })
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
