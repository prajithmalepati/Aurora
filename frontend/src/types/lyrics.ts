/** Lyrics as returned by GET /api/songs/{id}/lyrics. */
export interface LyricLine {
  t_ms: number
  line: string
}

export type LyricsSource = "lrc_file" | "embedded" | "lrclib"

export interface Lyrics {
  source: LyricsSource | null
  synced: LyricLine[] | null
  plain: string | null
  /** LRCLIB was to be asked and could not be reached. */
  failed?: boolean
}
