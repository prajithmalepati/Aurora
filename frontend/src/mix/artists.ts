/* Who sings a song, one by one: a credit names all of them in one text. */

/** Names with a divider of their own. */
const WHOLE = [
  "AC/DC", "Tyler, The Creator", "Earth, Wind & Fire", "Crosby, Stills, Nash & Young", "Crosby, Stills & Nash",
  "Emerson, Lake & Palmer", "Blood, Sweat & Tears", "Peter, Paul and Mary", "Peter, Paul & Mary",
]
const WHOLE_IN = new RegExp(`(${WHOLE.join("|")})`, "i")
const GUESTS = /\s*[([]\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]/gi
// eslint-disable-next-line no-control-regex -- tag files separate several artists with NUL
const DIVIDER = /\s*[;,/\\\u0000、，]\s*|\s+(?:feat\.?|ft\.?|featuring)\s+|\s+[x×]\s+/i

/** The same for every way a name is written: "A.R. Rahman", "A. R. Rahman" and "a r rahman". */
export function artistKey(name: string): string {
  const lower = name.toLowerCase()
  return lower.replace(/[.\s]+/g, "") || lower
}

/** "A & B" is still one piece. */
function pieces(credit: string): string[] {
  // a split with a group: every second part is a name that stays whole
  return credit
    .replace(GUESTS, "; $1")
    .split(WHOLE_IN)
    .flatMap((part, i) => (i % 2 ? [part] : part.split(DIVIDER)))
    .map((name) => name.trim())
    .filter(Boolean)
}

/** "A & B" is two people if one of them is also heard alone, else a band: "Simon & Garfunkel". */
function pair(name: string, alone: ReadonlySet<string>): string[] {
  const parts = name.split(/\s+&\s+/)
  const band = parts.length === 1 || WHOLE_IN.test(name) || parts.some((p) => /^the\s/i.test(p)) || !parts.some((p) => alone.has(artistKey(p)))
  return band ? [name] : parts
}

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
