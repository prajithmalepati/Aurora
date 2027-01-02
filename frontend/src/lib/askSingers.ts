/* A label's video is said to be by the label. Who sings it comes with the address of its sound, so it is known once it plays. */
import { api } from "@/lib/api"
import { comesWithAurora, sourceOf } from "@/lib/songSource"
import { libraryChanged } from "@/mix/stale"
import { learn } from "@/stores/soughtStore"
import type { ApiResponse, Song } from "@/types"

const asked = new Set<string>()

/** To be called as often as one likes with the song that plays. */
export function askSingers(song: Song | null): void {
  if (!song?.external_id || !comesWithAurora(song.source)) return
  const which = `${song.id} ${song.external_id}`
  if (asked.has(which)) return
  asked.add(which)
  const { id } = sourceOf(song.source) as { id: string }
  const path = `/addons/${encodeURIComponent(id)}/singers/${encodeURIComponent(song.external_id)}`
  api.post<ApiResponse<{ artist: string } | null>>(path, { artist: song.artist }).then(({ data }) => {
    if (!data) return
    learn(new Map([[song.id, { cover: null, artist: data.artist }]]))
    libraryChanged()
  }).catch(() => {})
}
