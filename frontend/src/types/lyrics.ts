/** Lyrics as returned by GET /api/songs/{id}/lyrics. */
export interface LyricLine {
  t_ms: number
  line: string
  /** How the words sound, in Latin letters; put here while it is shown. */
  latin?: string | null
}

export type LyricsSource = "lrc_file" | "embedded" | "lrclib"

export interface Lyrics {
  source: LyricsSource | null
  synced: LyricLine[] | null
  plain: string | null
  /** How each line of `synced` and of `plain` sounds; null where the song needs none. */
  latin?: (string | null)[] | null
  latin_plain?: (string | null)[] | null
  /** LRCLIB was to be asked and could not be reached. */
  failed?: boolean
}
