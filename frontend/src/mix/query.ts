/* The closest `/api/filter` text for a mix, and what that text cannot say exactly. */
import type { GroupId, LibraryIndex, Named } from "./index"
import { GROUPS, groupOf, valueOf, type MixState, type PickMode } from "./model"

export interface Query {
  query: string
  /** sentences for the person saving the mix */
  inexact: string[]
}

/** The engine refuses a query with more identifier-like words than this. */
const WORD_LIMIT = 50

const countWords = (query: string) => query.match(/[\p{Alphabetic}_][\p{Alphabetic}\p{N}_:]*/gu)?.length ?? 0

/** Quoted for the engine, which has no escapes: null when both quote marks are in the text. */
function quote(text: string): string | null {
  if (!text.includes('"')) return `"${text}"`
  return text.includes("'") ? null : `'${text}'`
}

const BARE = /^[A-Za-z_][A-Za-z0-9_]*$/
/** operator words, and the names the parser gives its own placeholders */
const RESERVED = /^(and|or|not|q(tag|field)\d+)$/i

const atom = (name: string) => (BARE.test(name) && !RESERVED.test(name) ? name : quote(name))

const plain = (name: string) => name.trim().toLowerCase()

/** Who else answers to a tag or playlist name: the engine looks in both at once. */
function namesakes(index: LibraryIndex, group: "tag" | "playlist", id: string, name: string): string[] {
  const answers = (kind: "tag" | "playlist", other: Named) => {
    if (kind === group && String(other.id) === id) return false
    const pieces = other.name.split(",")
    // a playlist name is cut at its first comma, a tag name gives every piece
    return (kind === "tag" ? pieces : pieces.slice(0, 1)).some((p) => plain(p) === plain(name))
  }
  return [
    ...index.tags.filter((t) => answers("tag", t)).map((t) => `the tag “${t.name}”`),
    ...index.playlists.filter((p) => answers("playlist", p)).map((p) => `the playlist “${p.name}”`),
  ]
}

const DECADE = /^(\d+)s$/
const LENGTH_TERMS: Record<string, string> = {
  short: "duration:<180",
  mid: "duration:180..300",
  long: "duration:>300",
}

/** The term for one pick (not yet negated), or null if the engine cannot name it. */
function term(index: LibraryIndex, group: GroupId, value: string, notes: Set<string>): string | null {
  if (group === "length") return LENGTH_TERMS[value] ?? null
  if (group === "era") {
    const decade = DECADE.exec(value)
    if (decade) return `year:${decade[1]}..${Number(decade[1]) + 9}`
    return value === "unknown" ? "NOT year:>0" : null
  }
  if (group === "genre" || group === "artist") {
    const found = index.facets[group].values.find((v) => v.value === value)
    const ways = (found?.spellings ?? [found?.label ?? value]).map(quote)
    if (ways.includes(null)) return null
    notes.add(
      group === "genre"
        ? "Genre matches by “contains”, ignoring case: “Pop” also takes “Synthpop”."
        : "Artist matches by “contains”, ignoring case: “Air” also takes “Jefferson Airplane”.",
    )
    const terms = ways.flatMap((quoted) => (group === "artist" ? [`artist:${quoted}`, `albumartist:${quoted}`] : [`genre:${quoted}`]))
    return terms.length > 1 ? `(${terms.join(" OR ")})` : terms[0]
  }
  const named = (group === "tag" ? index.tags : index.playlists).find((n) => String(n.id) === value)
  // the engine splits names on commas, so a name with one never matches
  if (!named || named.name.includes(",") || !named.name.trim()) return null
  const written = atom(named.name)
  const others = written === null ? [] : namesakes(index, group, value, named.name)
  if (others.length) notes.add(`“${named.name}” also takes the songs of ${others.join(" and ")}.`)
  return written
}

const negate = (t: string) => (t.startsWith("NOT ") ? t.slice(4) : `NOT ${t}`)

interface Clauses {
  /** ANDed together; each inner list is ORed */
  all: string[][]
  notes: Set<string>
}

function addGroup(out: Clauses, index: LibraryIndex, state: MixState, group: GroupId): void {
  const terms = (mode: PickMode) =>
    [...state.picks]
      .filter(([key, m]) => m === mode && groupOf(key) === group)
      .flatMap(([key]) => {
        const value = valueOf(key)
        const written = term(index, group, value, out.notes)
        if (written !== null) return [written]
        const label = index.facets[group].values.find((v) => v.key === key)?.label ?? value
        out.notes.add(`“${label}” cannot be written in a query and was left out.`)
        return []
      })
  const wanted = terms(1)
  if (state.all.has(group)) out.all.push(...wanted.map((t) => [t]))
  else if (wanted.length) out.all.push(wanted)
  out.all.push(...terms(-1).map((t) => [negate(t)]))
}

function addSearch(out: Clauses, q: string): void {
  for (const word of new Set(q.split(/\s+/).filter(Boolean))) {
    const quoted = quote(word)
    if (quoted === null) {
      out.notes.add(`“${word}” has both quote marks, so it was left out of the search.`)
      continue
    }
    out.all.push(["title", "artist", "album"].map((field) => `${field}:${quoted}`))
    out.notes.add("The query does not ignore accents.")
  }
}

/** The same term in fewer words: the symbol for NOT, and no quotes round a one-word value. */
const compact = (t: string) => t.replace(/^NOT /, "~").replace(/:"([\p{L}\p{N}_]+)"$/u, ":$1")

const join = (clauses: string[][], and: string, or: string) =>
  clauses.map((c) => (c.length > 1 ? `(${c.join(` ${or} `)})` : c[0])).join(` ${and} `)

export function toQuery(state: MixState, index: LibraryIndex): Query {
  const out: Clauses = { all: [], notes: new Set() }
  for (const g of GROUPS) addGroup(out, index, state, g.id)
  addSearch(out, state.q)
  let query = join(out.all, "AND", "OR")
  if (countWords(query) > WORD_LIMIT) {
    // symbol operators are not counted, nor is a second word per field value
    query = join(out.all.map((c) => c.map(compact)), "&", "|")
    if (countWords(query) > WORD_LIMIT) {
      out.notes.add(`The query is too long: the engine takes ${WORD_LIMIT} words. Pick fewer values.`)
    }
  }
  return { query, inexact: [...out.notes] }
}
