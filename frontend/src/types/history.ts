import type { Song } from "@/types"

export interface HistoryEntry {
  play_event_id: number
  /** Unix seconds */
  started_at: number
  listened_ms: number
  song: Song
}

export interface HistoryPage {
  data: HistoryEntry[]
  meta: { next_before: number | null }
}
