import type { ReactNode } from "react"
import type { GroupId } from "@/stores/settingsPageStore"

/** One row of the Settings page. A group is a list of these, and the search runs over all of them. */
export interface Setting {
  id: string
  group: GroupId
  /** heading over the rows that belong together */
  section?: string
  name: string
  line?: ReactNode
  /** what people may type for it, beside the words that are shown */
  words?: string
  /** stands under "More" */
  more?: boolean
  /** stands at the end of its group, after "More" */
  end?: boolean
  control?: ReactNode
  /** what a press anywhere on the row does */
  press?: () => void
  /** given, with `restore`, only while the value is not the default */
  reset?: () => void
  /** brings back what `reset` took away */
  restore?: () => void
  /** full width under the row */
  below?: ReactNode
  /** why it has no effect at the moment */
  idle?: string | false
}

export function differs<T>(value: T, usual: T, set: (value: T) => void): Pick<Setting, "reset" | "restore"> {
  return value === usual ? {} : { reset: () => set(usual), restore: () => set(value) }
}

/** Takes every changed setting back to how it came; returns what undoes that. */
export function resetAll(settings: Setting[]): () => void {
  const changed = settings.filter((s) => s.reset)
  for (const s of changed) s.reset!()
  return () => changed.forEach((s) => s.restore?.())
}

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")

/** The settings that hold every word typed, best first: in the name, then in the words, then in the line. */
export function findSettings(settings: Setting[], query: string, groupName: (id: GroupId) => string): Setting[] {
  const wanted = plain(query).split(/\s+/).filter(Boolean)
  if (!wanted.length) return []
  const score = (s: Setting) => {
    const name = plain(s.name)
    const rest = plain(`${s.words ?? ""} ${s.section ?? ""} ${groupName(s.group)}`)
    const line = typeof s.line === "string" ? plain(s.line) : ""
    let sum = 0
    for (const word of wanted) {
      const at = ` ${name}`.includes(` ${word}`) ? 4 : name.includes(word) ? 3 : ` ${rest}`.includes(` ${word}`) ? 2 : line.includes(word) ? 1 : 0
      if (!at) return 0
      sum += at
    }
    return sum
  }
  return settings
    .map((setting, i) => ({ setting, i, s: score(setting) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((r) => r.setting)
}
