/* A song from YouTube takes a few seconds to find. It is asked for while the one before it plays, so that it follows
   without a pause; one that turns out not to be there leaves the queue before its turn. */
import { api } from "@/lib/api"
import { isGuest, isOfRow } from "@/lib/guestSongs"
import { comesWithAurora, OPUS, sourceOf } from "@/lib/songSource"
import { learn } from "@/stores/outsideStore"
import { usePlayerStore } from "@/stores/playerStore"
import type { ApiResponse, Song } from "@/types"

/** What is found is good for some hours. */
const GOOD_MS = 60 * 60_000

const asked = new Map<number, number>()
/** the song that was last said to come next */
let next: number | null = null

/** To be called as often as one likes with the song that comes next, or with one that plays and has no cover yet.
    `next`: it follows, so its sound is to be fetched once the one that plays is there. `again`: it has just turned out
    not to play. */
export function askAhead(song: Song | null, { again = false, next: follows = false } = {}) {
  if (!song?.external_id || !comesWithAurora(song.source)) return
  const known = Date.now() - (asked.get(song.id) ?? -Infinity) < GOOD_MS
  if (!again && known && (!follows || next === song.id)) return
  if (follows) next = song.id
  asked.set(song.id, Date.now())
  const from = sourceOf(song.source) as { id: string }
  const answer = api.post<ApiResponse<{ cover: string | null }>>(`/addons/${encodeURIComponent(from.id)}/ahead/${encodeURIComponent(song.external_id)}${OPUS}`, {})
  answer.then(({ data }) => isOfRow(song) && learn([[song.id, data]])).catch((e: unknown) => {
    if ((e as { status?: number })?.status !== 404 || !isGuest(song)) return
    if (isOfRow(song)) learn([[song.id, null]])
    const { queue, queueIndex, removeFromQueue } = usePlayerStore.getState()
    const at = queue.findIndex((s, i) => s.id === song.id && i !== queueIndex)
    if (at >= 0) removeFromQueue(at, { quiet: true })
  })
}
