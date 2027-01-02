/* A song from YouTube takes a few seconds to find. It is asked for while the one before it plays, so that it follows
   without a pause; one that turns out not to be there leaves the queue before its turn. */
import { api } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"
import { slowly } from "@/lib/slowly"
import { comesWithAurora, OPUS, sourceOf } from "@/lib/songSource"
import { usePlayerStore } from "@/stores/playerStore"
import { learn } from "@/stores/soughtStore"
import type { ApiResponse, Song } from "@/types"

/** What is found is good for some hours. */
const GOOD_MS = 60 * 60_000
/** Where there was no answer, the song is asked for again after this. */
const AGAIN_MS = 10_000

const asked = new Map<number, number>()
/** the song that was last said to come next */
let next: number | null = null

function placeOf(song: Song): string | null {
  if (!comesWithAurora(song.source)) return null
  if (!isGuest(song)) return `/songs/${song.id}/ahead${OPUS}`
  const { id } = sourceOf(song.source) as { id: string }
  return song.external_id ? `/addons/${encodeURIComponent(id)}/ahead/${encodeURIComponent(song.external_id)}${OPUS}` : null
}

/** To be called as often as one likes with the song that comes next, or with one that plays and has no cover yet.
    `next`: it follows, so its sound is to be fetched once the one that plays is there. `again`: it has just turned out
    not to play. */
export function askAhead(song: Song | null, { again = false, next: follows = false } = {}) {
  const place = song && placeOf(song)
  if (!place) return
  const known = Date.now() - (asked.get(song.id) ?? -Infinity) < GOOD_MS
  if (!again && known && (!follows || next === song.id)) return
  if (follows) next = song.id
  asked.set(song.id, Date.now())
  const answer = slowly(() => api.post<ApiResponse<{ cover: string | null } | null>>(place, {}), { first: true })
  answer.then(({ data }) => data && learn(new Map([[song.id, data]]))).catch((e: unknown) => {
    if ((e as { status?: number })?.status !== 404) {
      asked.set(song.id, Date.now() - GOOD_MS + AGAIN_MS)
      return
    }
    if (!isGuest(song)) learn(new Map([[song.id, null]]))
    const { queue, queueIndex, removeFromQueue } = usePlayerStore.getState()
    const at = queue.findIndex((s, i) => s.id === song.id && i !== queueIndex)
    if (at >= 0) removeFromQueue(at, { quiet: true })
  })
}
