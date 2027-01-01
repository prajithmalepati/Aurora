import { formatDuration } from "@/lib/utils"
import type { Lyrics } from "@/types/lyrics"
import type { HeldBack } from "./useSongLyrics"

const named = (language: string) => language[0].toUpperCase() + language.slice(1)

/** What stands where words would be. */
export const nothingHere = (lyrics: Lyrics | null, heldBack: HeldBack | null) =>
  heldBack ? `Found lyrics${heldBack.language ? ` in ${named(heldBack.language)}` : ""}, but this song seems to be in another language.`
    : lyrics?.source === "refused" ? "You said this song has no lyrics."
    : "No lyrics found for this song."

/** "0.75 s later" */
export const shiftWords = (ms: number) => (ms ? `${Math.abs(ms) / 1000} s ${ms > 0 ? "later" : "earlier"}` : "As found")

/** Timed words of another length run away from the song. */
export function lengthOf(hit: { duration: number | null }, song: { duration?: number | null }): string {
  if (!hit.duration) return ""
  const off = song.duration ? Math.round(hit.duration - song.duration) : 0
  const length = formatDuration(hit.duration)
  return Math.abs(off) <= 3 ? length : `${length}, ${formatDuration(Math.abs(off))} ${off > 0 ? "longer" : "shorter"}`
}
