/* The search for all songs a playlist waits for. The server does it by itself; what it finds is shown as it comes, for as
   long as the window is open. */
import { useSyncExternalStore } from "react"
import { create } from "zustand"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { guestOfRow } from "@/lib/guestSongs"
import { toast } from "@/lib/toast"
import { libraryChanged } from "@/mix/stale"
import { learn } from "@/stores/outsideStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { rowSource } from "@/stores/youtubeStore"
import type { ApiResponse, Outside } from "@/types"

export interface Finding {
  run: number
  playlist_id: number
  /** rows that wait, and how many of them were found or asked for */
  total: number
  done: number
  found: number
  /** resting: YouTube refuses to answer, and is asked again `until` then */
  stage: "running" | "resting" | "stopped" | "ended"
  /** in seconds */
  until: number | null
  /** what is wrong, where it ended before all were asked for */
  said: string | null
  news: { row: number; outside: Outside | null }[]
  /** how many rows were told of so far */
  next: number
}

const useFinding = create<{ now: Finding | null }>(() => ({ now: null }))

/** What was found, into the open playlist, its queue and its covers. */
function takeIn({ playlist_id, news }: Finding): void {
  const source = rowSource()
  const { activePlaylist: open } = usePlaylistStore.getState()
  if (!news.length || !source || open?.id !== playlist_id || !open.waiting) return
  const found = new Map(news.map(({ row, outside }) => [row, outside]))
  const waiting = open.waiting.map((row) => {
    const outside = found.get(row.id)
    return outside === undefined ? row : { ...row, outside, not_found_at: outside ? null : new Date().toISOString() }
  })
  usePlaylistStore.setState({ activePlaylist: { ...open, waiting } })
  learn(waiting.flatMap((row) => (found.has(row.id) ? [[guestOfRow(source, row).id, found.get(row.id) ?? null] as [number, Outside | null]] : [])))
}

let timer: ReturnType<typeof setTimeout> | undefined
/** raised with every change by the listener, so that an answer from before it is dropped */
let asked = 0

function take(now: Finding | null): void {
  const was = useFinding.getState().now
  if (now) takeIn(now)
  useFinding.setState({ now })
  const goesOn = now?.stage === "running" || now?.stage === "resting"
  if (now?.stage === "ended" && was?.run === now.run && was.stage !== "ended") {
    // the playlist's picture is made of the covers that were found
    libraryChanged()
    if (now.said) toast.error(now.said)
    else toast.success(`${now.found.toLocaleString()} of ${now.total.toLocaleString()} missing songs found on YouTube`)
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
