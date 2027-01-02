/* What "Looking back" says about a year, a month or all time. */
import { api } from "@/lib/api"
import { artistKey, artistsOf } from "@/lib/artists"
import type { Song } from "@/types"

interface Heard {
  plays: number
  listened_ms: number
}

type Step = "year" | "month" | "day"

/** `GET /api/history/looking-back` */
export interface LookingBack extends Heard {
  /** when the first thing ever was heard, in Unix seconds */
  first: number | null
  songs: number
  new_songs: number
  albums: number
  top_songs: (Heard & { song: Song })[]
  top_albums: (Heard & { album: string; artist: string; song: Song })[]
  /** everybody a credit names is in one text */
  credits: (Heard & { artist: string; /** a song of theirs is in the library */ here: boolean })[]
  /** "2026", "2026-11" or "2026-11-03"; only where something was heard */
  when: [string, number][]
  hours: number[]
}

export interface Period {
  /** "2026", "2026-12" or "all", as the time line names them */
  key: string
  label: string
  /** Unix seconds */
  from: number
  to: number
  step: Step
}

const seconds = (year: number, month = 0) => new Date(year, month, 1).getTime() / 1000
const two = (n: number) => String(n).padStart(2, "0")
const monthName = (year: number, month: number, style: "long" | "short", language?: string) =>
  new Date(year, month, 1).toLocaleDateString(language, { month: style })

/** The period a key names. `first` is when anything was heard at all. */
export function periodOf(key: string, first: number | null, now: Date, language?: string): Period {
  if (key === "all") {
    const begun = first === null ? now : new Date(first * 1000)
    const step = now.getFullYear() - begun.getFullYear() > 1 ? "year" : "month"
    return { key, label: "All time", from: 0, to: Math.floor(now.getTime() / 1000) + 86_400, step }
  }
  const [year, month] = key.split("-").map(Number)
  if (!month) return { key, label: key, from: seconds(year), to: seconds(year + 1), step: "month" }
  return { key, label: `${monthName(year, month - 1, "long", language)} ${year}`, from: seconds(year, month - 1), to: seconds(year, month), step: "day" }
}

/** In January the year to look back on is the last one. */
export function firstPeriod(now: Date): string {
  return String(now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear())
}

/** Every period with something in it: all time, the years, and the last twelve months. */
export function periodKeys(first: number, now: Date): string[] {
  const begun = new Date(first * 1000)
  const years: string[] = []
  for (let year = now.getFullYear(); year >= begun.getFullYear(); year--) years.push(String(year))
  const months: string[] = []
  for (let back = 0; back < 12; back++) {
    const at = new Date(now.getFullYear(), now.getMonth() - back, 1)
    if (new Date(at.getFullYear(), at.getMonth() + 1, 1) <= begun) break
    months.push(`${at.getFullYear()}-${two(at.getMonth() + 1)}`)
  }
  return ["all", ...years, ...months]
}

export interface Bar {
  key: string
  /** under it */
  short: string
  /** in words: "November", "3 November" */
  name: string
  ms: number
}

/** The whole time line of a period, with the stretches in which nothing was heard. */
export function timeLine({ key, step }: Period, { when, first }: Pick<LookingBack, "when" | "first">, now: Date, language?: string): Bar[] {
  const heard = new Map(when)
  const bar = (key: string, short: string, name: string): Bar => ({ key, short, name, ms: heard.get(key) ?? 0 })
  if (step === "day") {
    const [year, month] = key.split("-").map(Number)
    const days = new Date(year, month, 0).getDate()
    const named = (day: number) => new Date(year, month - 1, day).toLocaleDateString(language, { day: "numeric", month: "long" })
    return Array.from({ length: days }, (_, i) => bar(`${key}-${two(i + 1)}`, i % 7 ? "" : String(i + 1), named(i + 1)))
  }
  const begun = first === null ? now : new Date(first * 1000)
  if (step === "year") {
    const years = Array.from({ length: now.getFullYear() - begun.getFullYear() + 1 }, (_, i) => String(begun.getFullYear() + i))
    return years.map((year) => bar(year, year, year))
  }
  const from = key === "all" ? begun : new Date(Number(key), 0, 1)
  const count = key === "all" ? (now.getFullYear() - from.getFullYear()) * 12 + now.getMonth() - from.getMonth() + 1 : 12
  return Array.from({ length: count }, (_, i) => {
    const at = new Date(from.getFullYear(), from.getMonth() + i, 1)
    const [year, month] = [at.getFullYear(), at.getMonth()]
    const name = monthName(year, month, "long", language)
    return bar(`${year}-${two(month + 1)}`, monthName(year, month, "short", language), key === "all" ? `${name} ${year}` : name)
  })
}

export function hourLine(hours: number[], language?: string): Bar[] {
  const at = (hour: number) => new Date(2000, 0, 1, hour).toLocaleTimeString(language, { hour: "numeric" })
  return hours.map((ms, hour) => ({ key: String(hour), short: hour % 6 ? "" : at(hour), name: `${at(hour)} to ${at((hour + 1) % 24)}`, ms }))
}

export interface HeardArtist extends Heard {
  name: string
  /** a song of theirs is in the library */
  here: boolean
}

/** The artists one by one, the longest heard first. Who sings together was heard by both. */
export function artistsHeard(credits: LookingBack["credits"]): HeardArtist[] {
  const named = artistsOf(credits.map((credit) => credit.artist))
  const artists = new Map<string, HeardArtist>()
  credits.forEach((credit, i) => {
    for (const name of named[i]) {
      if (name === "Unknown Artist") continue
      const was = artists.get(artistKey(name))
      if (was) {
        was.plays += credit.plays
        was.listened_ms += credit.listened_ms
        was.here ||= credit.here
      } else artists.set(artistKey(name), { name, here: credit.here, plays: credit.plays, listened_ms: credit.listened_ms })
    }
  })
  return [...artists.values()].sort((a, b) => b.listened_ms - a.listened_ms)
}

/** "43 minutes", "3 hours 12 minutes", "41 hours" */
export function howLong(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  const of = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`
  if (minutes < 60) return of(minutes, "minute")
  const hours = Math.floor(minutes / 60)
  if (hours >= 10) return of(Math.round(minutes / 60), "hour")
  return minutes % 60 ? `${of(hours, "hour")} ${of(minutes % 60, "minute")}` : of(hours, "hour")
}

export const count = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`

export async function lookBack({ from, to, step }: Pick<Period, "from" | "to" | "step">): Promise<LookingBack> {
  return (await api.get<{ data: LookingBack }>(`/history/looking-back?from=${from}&to=${to}&step=${step}`)).data
}
