const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MONTH = 30 * DAY
const YEAR = 365 * DAY

/** "just now", "5m ago", "3h ago", "3d ago", "2mo ago", "1y ago"; "Never" when missing or unparseable. */
export function formatRelativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "Never"
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return "Never"
  const diff = now - t
  if (diff < MINUTE) return "just now"
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m ago`
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`
  if (diff < MONTH) return `${Math.floor(diff / DAY)}d ago`
  if (diff < YEAR) return `${Math.floor(diff / MONTH)}mo ago`
  return `${Math.floor(diff / YEAR)}y ago`
}

/** Full local date and time for a hover title; empty string when missing. */
export function formatFullDate(iso: string | null | undefined): string {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString()
}
