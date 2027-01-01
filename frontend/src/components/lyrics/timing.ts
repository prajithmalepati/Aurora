/* Words that run ahead of a song or behind it are set right by ear: a press on a line says that it is sung now. */
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { shiftLyrics, useLyricsChoices } from "@/stores/lyricsChoiceStore"
import { usePlayerStore } from "@/stores/playerStore"
import type { Lyrics } from "@/types/lyrics"

/** from hearing a line begin to pressing it */
const HAND_MS = 250

export const keepShift = (song: number, ms: number) => void shiftLyrics(song, ms).catch((e: unknown) => toast.error(errorMessage(e) ?? "That did not work"))

/** How much later the words are sung than their times say. */
export function useShift(song: number | undefined, lyrics: Lyrics | null): number {
  const shifted = useLyricsChoices((s) => s.shifted)
  return shifted && shifted.song === song ? shifted.ms : lyrics?.shift_ms ?? 0
}

export const useTiming = (song: number | undefined) => useLyricsChoices((s) => s.timing !== null && s.timing === song)

/** The line that stands at `t_ms` with this shift begins now. */
export function singNow(song: number, t_ms: number, shift: number): void {
  const now = usePlayerStore.getState().seek * 1000 - HAND_MS
  keepShift(song, Math.round((shift + now - t_ms) / 50) * 50)
}
