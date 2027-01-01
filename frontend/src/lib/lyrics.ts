import type { LyricLine, Lyrics } from "@/types/lyrics"

/**
 * Index of the line being sung at `positionSec`: the last line whose time is
 * at or before the position. -1 before the first line or when there are none.
 * Lines must be sorted by `t_ms` (the server guarantees this).
 */
export function activeLineIndex(lines: readonly LyricLine[], positionSec: number): number {
  const ms = positionSec * 1000
  let lo = 0
  let hi = lines.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].t_ms <= ms) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

/** The lines at the times they are sung at, which can be before the song begins. */
export const shiftedBy = (lines: LyricLine[], ms: number): LyricLine[] =>
  ms ? lines.map((l) => ({ ...l, t_ms: l.t_ms + ms })) : lines

/** A wait before the first words from this long on gets a line of its own. */
export const LONG_WAIT_MS = 8000

export const hasWords = (line: string) => !/^[\s\u2669-\u266c]*$/.test(line)

export function withWaits(lines: LyricLine[]): LyricLine[] {
  const first = lines[0]
  return first && hasWords(first.line) && first.t_ms >= LONG_WAIT_MS ? [{ t_ms: 0, line: "" }, ...lines] : lines
}

/** The lines with how they sound, or the lines themselves while that is not shown. */
export function withLatin(lines: LyricLine[], latin: Lyrics["latin"], shown: boolean): LyricLine[] {
  return shown && latin ? lines.map((l, i) => (latin[i] ? { ...l, latin: latin[i] } : l)) : lines
}

export const hasKana = (text: string) => /(?!\p{P})[\p{sc=Hiragana}\p{sc=Katakana}]/u.test(text)

/** The language a line's letters belong to, as near as the letters tell. */
const SCRIPTS: [RegExp, string][] = [
  [/\p{sc=Hangul}/u, "ko"], [/\p{sc=Han}/u, "zh"], [/\p{sc=Cyrillic}/u, "ru"], [/\p{sc=Greek}/u, "el"],
  [/\p{sc=Armenian}/u, "hy"], [/\p{sc=Georgian}/u, "ka"], [/\p{sc=Devanagari}/u, "hi"], [/\p{sc=Bengali}/u, "bn"],
  [/\p{sc=Gurmukhi}/u, "pa"], [/\p{sc=Gujarati}/u, "gu"], [/\p{sc=Oriya}/u, "or"], [/\p{sc=Tamil}/u, "ta"],
  [/\p{sc=Telugu}/u, "te"], [/\p{sc=Kannada}/u, "kn"], [/\p{sc=Malayalam}/u, "ml"], [/\p{sc=Arabic}/u, "ar"],
  [/\p{sc=Hebrew}/u, "he"], [/\p{sc=Thai}/u, "th"],
]

/** `japanese`: the song has kana, so its characters are read as Japanese. */
export function langOf(line: string, japanese: boolean): string | undefined {
  if (hasKana(line)) return "ja"
  const lang = SCRIPTS.find(([letters]) => letters.test(line))?.[1]
  return lang === "zh" && japanese ? "ja" : lang
}
