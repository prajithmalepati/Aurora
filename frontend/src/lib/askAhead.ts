/* A song from YouTube takes a few seconds to find. It is asked for while the one before it plays, so that it follows
   without a pause; one that turns out not to be there leaves the queue before its turn. */
import { api } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"
import { comesWithAurora, sourceOf } from "@/lib/songSource"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

/** What is found is good for some hours. */
const GOOD_MS = 60 * 60_000

let last: { id: number; at: number } | null = null

/** To be called as often as one likes with the song that comes next. */
export function askAhead(song: Song | null) {
  if (!song?.external_id || !comesWithAurora(song.source)) return
  if (last?.id === song.id && Date.now() - last.at < GOOD_MS) return
  last = { id: song.id, at: Date.now() }
  const from = sourceOf(song.source) as { id: string }
  api.post(`/addons/${encodeURIComponent(from.id)}/ahead/${encodeURIComponent(song.external_id)}`, {}).catch((e: unknown) => {
    if ((e as { status?: number })?.status !== 404 || !isGuest(song)) return
    const { queue, queueIndex, removeFromQueue } = usePlayerStore.getState()
    const at = queue.findIndex((s, i) => s.id === song.id && i !== queueIndex)
    if (at >= 0) removeFromQueue(at, { quiet: true })
  })
}
