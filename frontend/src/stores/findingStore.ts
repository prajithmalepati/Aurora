/* The search for all songs of a playlist that play from YouTube. The server does it by itself; what it finds is shown as it comes, for as
   long as the window is open. */
import { useSyncExternalStore } from "react"
import { create } from "zustand"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { libraryChanged } from "@/mix/stale"
import { learn } from "@/stores/soughtStore"
import type { ApiResponse } from "@/types"

export interface Finding {
  run: number
  playlist_id: number
  /** its songs from there, and how many of them were found or asked for */
  total: number
  done: number
  found: number
  /** resting: YouTube refuses to answer, and is asked again `until` then */
  stage: "running" | "resting" | "stopped" | "ended"
  /** in seconds */
  until: number | null
  /** what is wrong, where it ended before all were asked for */
  said: string | null
  news: { song: number; there: { cover: string | null } | null }[]
  /** how many songs were told of so far */
  next: number
}

const useFinding = create<{ now: Finding | null }>(() => ({ now: null }))

let timer: ReturnType<typeof setTimeout> | undefined
/** raised with every change by the listener, so that an answer from before it is dropped */
let asked = 0

function take(now: Finding | null): void {
  const was = useFinding.getState().now
  if (now) learn(new Map(now.news.map(({ song, there }) => [song, there])), { many: true })
  useFinding.setState({ now })
  const goesOn = now?.stage === "running" || now?.stage === "resting"
  if (now?.stage === "ended" && was?.run === now.run && was.stage !== "ended") {
    // the playlist's picture is made of the covers that were found
    libraryChanged()
    if (now.said) toast.error(now.said)
    else toast.success(`${now.found.toLocaleString()} of ${now.total.toLocaleString()} songs found on YouTube`)
  }
  clearTimeout(timer)
  if (goesOn) timer = setTimeout(() => void look(), now.stage === "running" ? 2_000 : 15_000)
}

async function look(): Promise<void> {
  const mine = asked
  const { now: was } = useFinding.getState()
  try {
    const { data } = await api.get<ApiResponse<Finding | null>>(`/playlists/finding?since=${was?.next ?? 0}`)
    if (mine !== asked) return
    // of another search all is new
    if (was && data && data.run !== was.run) {
      useFinding.setState({ now: null })
      return await look()
    }
    take(data)
  } catch {
    clearTimeout(timer)
    timer = setTimeout(() => void look(), 15_000)
  }
}

async function change(send: () => Promise<ApiResponse<Finding | null>>): Promise<void> {
  asked++
  clearTimeout(timer)
  try {
    const { data } = await send()
    asked++
    take(data)
  } catch (e) {
    toast.error(errorMessage(e) ?? "That did not work")
    void look()
  }
}

export const findAll = (playlistId: number, source: string) => change(() => api.post(`/playlists/${playlistId}/finding`, { addon_id: source }))
export const stopFinding = () => change(() => api.delete("/playlists/finding"))

function follow(changed: () => void): () => void {
  const stop = useFinding.subscribe(changed)
  void look()
  return stop
}

const current = () => useFinding.getState().now

/** How far the last search is. The server is asked once a page uses this. */
export const useFindingNow = () => useSyncExternalStore(follow, current, current)
