/* Who sings a song, one by one: a credit names all of them in one text. */

import names from "./whole-names.json"

/** Names with a divider of their own, which the scanner reads too (rust/core/src/scanner/artists.rs), and numbers:
 *  "10,000 Maniacs". Of two that begin alike the longer one comes first. */
const WHOLE = names.toSorted((a, b) => b.length - a.length).map((name) => name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"))
const WHOLE_IN = new RegExp(`\\b(?:${WHOLE.join("|")}|\\d+,\\d{3})\\b`, "gi")
const GUESTS = /\s*[([]\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]/gi
// eslint-disable-next-line no-control-regex -- tag files separate several artists with NUL
const DIVIDER = /\s*[;,/\\\u0000、，]\s*|\s+(?:feat\.?|ft\.?|featuring)\s+|\s+[x×]\s+/i

/** The same for every way a name is written: "A.R. Rahman", "A. R. Rahman" and "a r rahman". */
export function artistKey(name: string): string {
  const lower = name.toLowerCase()
  return lower.replace(/[.\s]+/g, "") || lower
}

/** What stands for a divider inside a whole name while the credit is cut. */
const KEPT = 0xe000

/** "A & B" is still one piece. */
function pieces(credit: string): string[] {
  return credit
    .replace(GUESTS, "; $1")
    .replace(WHOLE_IN, (name) => name.replace(/[;,/\\]/g, (c) => String.fromCharCode(KEPT + c.charCodeAt(0))))
    .split(DIVIDER)
    .map((name) => name.replace(/[\ue000-\ue0ff]/g, (c) => String.fromCharCode(c.charCodeAt(0) - KEPT)).trim())
    .filter(Boolean)
}

/** "A & B" is two people if one of them is also heard alone, else a band: "Simon & Garfunkel". */
function pair(name: string, alone: ReadonlySet<string>): string[] {
  const parts = name.split(/\s+&\s+/)
  const band = parts.length === 1 || name.search(WHOLE_IN) >= 0 || parts.some((p) => /^the\s/i.test(p)) || !parts.some((p) => alone.has(artistKey(p)))
  return band ? [name] : parts
}

/** Whom a credit names first: songs of one album may have different guests. */
export const firstArtist = (credit: string): string => pieces(credit)[0] ?? credit

/** The artists of every credit. */
export function artistsOf(credits: readonly (string | null)[]): string[][] {
  const known = new Map<string, string[]>()
  for (const credit of credits) if (credit && !known.has(credit)) known.set(credit, pieces(credit))
  const alone = new Set<string>()
  for (const names of known.values()) for (const name of names) if (!name.includes("&")) alone.add(artistKey(name))
  for (const [credit, names] of known) known.set(credit, names.flatMap((name) => pair(name, alone)))
  return credits.map((credit) => (credit ? known.get(credit)! : []))
}

/** What the artists of one credit may be called in Mix; whoever is not in there falls away. */
export function artistKeys(credit: string): string[] {
  const names = pieces(credit)
  return [...new Set([...names, ...names.flatMap((name) => name.split(/\s+&\s+/))].map(artistKey))]
}
