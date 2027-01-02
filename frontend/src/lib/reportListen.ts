/* How the server is told what was heard. */
import { saidToBe, trackOf } from "@/lib/guestSongs"
import type { Song } from "@/types"

/** How much of one listen has been heard. */
export interface PlayReportBody {
  started_at: number
  listened_ms: number
  span_s?: number
}

/** The path and what is sent there. A song from outside the library is told with its name, so that the history knows
 *  it; null when it is not known which one that was. */
export function listenReport(songId: number, song: Song | null | undefined, body: PlayReportBody): [path: string, body: unknown] | null {
  if (songId >= 0) return [`/songs/${songId}/played`, body]
  if (!song?.external_id) return null
  const { addonId, track } = trackOf(song)
  return [`/addons/${encodeURIComponent(addonId)}/heard`, { song: saidToBe(track), ...body }]
}
