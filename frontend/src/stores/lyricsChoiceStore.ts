import { create } from "zustand"
import { api } from "@/lib/api"
import { isGuest, saidToBe, trackOf } from "@/lib/guestSongs"
import { usePlayerStore } from "@/stores/playerStore"
import type { ApiResponse } from "@/types"

/** What a song's words can be told to be: one of those found, a text, the held-back ones, or none. */
export type LyricsChoice = { hit: number } | { text: string } | "others" | "nothing"

interface LyricsChoices {
  /** raised with every choice: the words on screen are asked for again */
  revision: number
  /** a song that is not in the library, whose held-back words are shown until the next one */
  anyway: number | null
  /** the song whose words are being set right: a press on a line says that it is sung now */
  timing: number | null
  /** set since the words on screen were asked for */
  shifted: { song: number; ms: number } | null
}

export const useLyricsChoices = create<LyricsChoices>(() => ({ revision: 0, anyway: null, timing: null, shifted: null }))

const askAgain = () => useLyricsChoices.setState((s) => ({ revision: s.revision + 1, timing: null, shifted: null }))

/** The number under which a choice for a song is kept. One that plays without being in the library gets its own. */
export async function keptId(songId: number): Promise<number> {
  if (songId >= 0) return songId
  const song = usePlayerStore.getState().currentSong
  if (song?.id !== songId || !song.external_id) throw new Error("This song does not play any more")
  const { addonId, track } = trackOf(song)
  const { data } = await api.post<ApiResponse<{ id: number }>>(`/addons/${encodeURIComponent(addonId)}/known`, saidToBe(track))
  return data.id
}

/** Throws, with the words to show, when it could not be kept. */
export async function chooseLyrics(songId: number, choice: LyricsChoice): Promise<void> {
  await api.put(`/songs/${await keptId(songId)}/lyrics/choice`, choice)
  askAgain()
}

export async function showAnyway(songId: number): Promise<void> {
  if (isGuest({ id: songId })) useLyricsChoices.setState({ anyway: songId })
  else await chooseLyrics(songId, "others")
}

/** Words are shown `ms` later than their times say. */
export async function shiftLyrics(song: number, ms: number): Promise<void> {
  const was = useLyricsChoices.getState().shifted
  useLyricsChoices.setState({ shifted: { song, ms } })
  try {
    await api.put(`/songs/${await keptId(song)}/lyrics/shift`, { ms })
  } catch (e) {
    useLyricsChoices.setState({ shifted: was })
    throw e
  }
}

/** Aurora looks for the words itself again. */
export async function takeBackChoice(songId: number): Promise<void> {
  await api.delete(`/songs/${await keptId(songId)}/lyrics/choice`)
  askAgain()
}
