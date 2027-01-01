import { create } from "zustand"
import { api } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"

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

/** Throws, with the words to show, when it could not be kept. */
export async function chooseLyrics(songId: number, choice: LyricsChoice): Promise<void> {
  await api.put(`/songs/${songId}/lyrics/choice`, choice)
  askAgain()
}

export async function showAnyway(songId: number): Promise<void> {
  if (isGuest({ id: songId })) useLyricsChoices.setState({ anyway: songId })
  else await chooseLyrics(songId, "others")
}

/** Words are shown `ms` later than their times say. For a song that is not in the library only until the next one. */
export async function shiftLyrics(song: number, ms: number): Promise<void> {
  const was = useLyricsChoices.getState().shifted
  useLyricsChoices.setState({ shifted: { song, ms } })
  if (isGuest({ id: song })) return
  try {
    await api.put(`/songs/${song}/lyrics/shift`, { ms })
  } catch (e) {
    useLyricsChoices.setState({ shifted: was })
    throw e
  }
}

/** Aurora looks for the words itself again. */
export async function takeBackChoice(songId: number): Promise<void> {
  await api.delete(`/songs/${songId}/lyrics/choice`)
  askAgain()
}
