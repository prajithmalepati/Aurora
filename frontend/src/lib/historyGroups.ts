import type { HistoryEntry } from "@/types/history"

export interface HistoryGroup {
  label: string
  entries: HistoryEntry[]
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/** Local-time day label: Today, Yesterday, a weekday for the last week, else a date. */
export function dayLabel(startedAtSec: number, now: Date = new Date()): string {
  const day = startOfDay(new Date(startedAtSec * 1000))
  const today = startOfDay(now)
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000)
  if (diff <= 0) return "Today"
  if (diff === 1) return "Yesterday"
  if (diff < 7) return WEEKDAYS[day.getDay()]
  const base = `${day.getDate()} ${MONTHS[day.getMonth()]}`
  return day.getFullYear() === today.getFullYear() ? base : `${base} ${day.getFullYear()}`
}

/** Local HH:MM */
export function playTime(startedAtSec: number): string {
  const d = new Date(startedAtSec * 1000)
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

/** Group newest-first entries into consecutive day groups. */
export function groupByDay(entries: HistoryEntry[], now: Date = new Date()): HistoryGroup[] {
  const groups: HistoryGroup[] = []
  for (const e of entries) {
    const label = dayLabel(e.started_at, now)
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.entries.push(e)
    else groups.push({ label, entries: [e] })
  }
  return groups
}

/** The loaded plays with the server's newest page laid over them: new ones join, known ones are renewed. */
export function withNewest(loaded: HistoryEntry[], newest: HistoryEntry[]): HistoryEntry[] {
  const renewed = new Set(newest.map((e) => e.play_event_id))
  return [...newest, ...loaded.filter((e) => !renewed.has(e.play_event_id))].sort(
    (a, b) => b.started_at - a.started_at || b.play_event_id - a.play_event_id,
  )
}

/** Was less than half of the song heard (4 minutes of a long one)? Then the list says how much. */
export function heardLittle(entry: HistoryEntry): boolean {
  const { duration } = entry.song
  return !!duration && entry.listened_ms < Math.min(duration * 500, 240_000)
}
