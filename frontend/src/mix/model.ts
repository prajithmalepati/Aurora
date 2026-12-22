/* What the wall shows for a set of picks. Pure: ported from the prototype's shared filters and wall layout. */
import { fold, type Arrange, type GroupId, type LibraryIndex } from "./index"

export type PickMode = 1 | -1

export const GROUPS: readonly { id: GroupId; label: string; multi: boolean }[] = [
  { id: "genre", label: "Genre", multi: true },
  { id: "era", label: "Era", multi: false },
  { id: "artist", label: "Artist", multi: false },
  { id: "playlist", label: "Playlist", multi: true },
  { id: "tag", label: "Tag", multi: true },
  { id: "length", label: "Length", multi: false },
]

export interface MixState {
  /** `group:value` to 1 (include) or -1 (leave out), in the order they were picked */
  picks: ReadonlyMap<string, PickMode>
  /** groups that ask for all of their picks instead of any */
  all: ReadonlySet<GroupId>
  q: string
  arrange: Arrange
}

export const emptyState = (): MixState => ({ picks: new Map(), all: new Set(), q: "", arrange: "colour" })

export const groupOf = (key: string) => key.slice(0, key.indexOf(":")) as GroupId
export const valueOf = (key: string) => key.slice(key.indexOf(":") + 1)

export function setPick(state: MixState, key: string, mode: PickMode | 0): MixState {
  const picks = new Map(state.picks)
  if (mode) picks.set(key, mode)
  else picks.delete(key)
  return { ...state, picks }
}

export function setJoin(state: MixState, group: GroupId, all: boolean): MixState {
  const next = new Set(state.all)
  if (all && GROUPS.some((g) => g.id === group && g.multi)) next.add(group)
  else next.delete(group)
  return { ...state, all: next }
}

/** The row of song `id`: the index is ordered by id. */
export function rowOf(index: LibraryIndex, id: number): number {
  let low = 0
  let high = index.size - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (index.id[mid] === id) return mid
    if (index.id[mid] < id) low = mid + 1
    else high = mid - 1
  }
  return -1
}

/** Picks of things that are gone would match nothing and could not be taken back in a menu. */
export function prune(state: MixState, index: LibraryIndex): MixState {
  const picks = [...state.picks].filter(([key]) => index.facets[groupOf(key)].values.some((v) => v.key === key))
  return picks.length === state.picks.size ? state : { ...state, picks: new Map(picks) }
}

/** One group of the state, ready to be tested against songs. */
interface Test {
  offsets: Int32Array
  codes: Int32Array
  /** per value: 1, -1 or 0 */
  pick: Int8Array
  wanted: number
  all: boolean
  counts: Int32Array
  /** of the song being looked at */
  hits: number
  out: number
  outCode: number
}

function prepare(index: LibraryIndex, state: MixState, group: GroupId): Test {
  const { values, offsets, codes } = index.facets[group]
  const pick = new Int8Array(values.length)
  const code = new Map(values.map((v, i) => [v.key, i]))
  let wanted = 0
  for (const [key, mode] of state.picks) {
    if (groupOf(key) !== group) continue
    if (mode === 1) wanted++
    const at = code.get(key)
    if (at !== undefined) pick[at] = mode
  }
  const counts = new Int32Array(values.length)
  return { offsets, codes, pick, wanted, all: state.all.has(group), counts, hits: 0, out: 0, outCode: -1 }
}

/** Does the song pass this group? Also notes what the counts need to know. */
function passes(t: Test, song: number): boolean {
  t.hits = 0
  t.out = 0
  for (let k = t.offsets[song], end = t.offsets[song + 1]; k < end; k++) {
    const code = t.codes[k]
    const pick = t.pick[code]
    if (pick === 1) t.hits++
    else if (pick === -1) {
      t.out++
      t.outCode = code
    }
  }
  if (t.out) return false
  return !t.wanted || (t.all ? t.hits === t.wanted : t.hits > 0)
}

/**
 * Count the song under its own values of `t`: in any mode whatever else is included, in all mode only
 * if it has every pick. A left-out value counts what including it would bring back. All other groups pass.
 */
function count(t: Test, song: number): void {
  if (t.out > 1 || (t.all && t.hits !== t.wanted)) return
  // left out by one value only: including that value brings it back
  if (t.out === 1) t.counts[t.outCode]++
  else for (let k = t.offsets[song], end = t.offsets[song + 1]; k < end; k++) t.counts[t.codes[k]]++
}

export interface Evaluation {
  /** 1 for every song of the mix */
  matched: Uint8Array
  count: number
  /** seconds */
  duration: number
  /** per value of each group: the songs that have it, as far as the rest of the picks allow */
  counts: Record<GroupId, Int32Array>
}

export function evaluate(index: LibraryIndex, state: MixState): Evaluation {
  const words = fold(state.q).split(/\s+/).filter(Boolean)
  const tests = GROUPS.map((g) => prepare(index, state, g.id))
  const matched = new Uint8Array(index.size)
  let total = 0
  let duration = 0
  for (let song = 0; song < index.size; song++) {
    if (words.length && !words.every((w) => index.search[song].includes(w))) continue
    let failures = 0
    let failed = -1
    for (let g = 0; g < tests.length; g++) {
      if (!passes(tests[g], song)) {
        failures++
        failed = g
      }
    }
    if (failures === 0) {
      matched[song] = 1
      total++
      duration += index.duration[song]
      for (let g = 0; g < tests.length; g++) count(tests[g], song)
    } else if (failures === 1) count(tests[failed], song)
  }
  const counts = Object.fromEntries(GROUPS.map((g, i) => [g.id, tests[i].counts])) as Evaluation["counts"]
  return { matched, count: total, duration, counts }
}

export interface Wall {
  /** cover numbers in the order they stand */
  covers: Int32Array
  /** cover i holds `songs[starts[i]..starts[i + 1]]` */
  starts: Int32Array
  /** the matching songs, cover by cover: the order "play all" uses */
  songs: Int32Array
}

/** A cover stands where its first matching song falls in the chosen order. */
export function wall(index: LibraryIndex, matched: Uint8Array, arrange: Arrange): Wall {
  const order = index.order[arrange]
  const place = new Int32Array(index.coverKey.length).fill(-1)
  const covers: number[] = []
  const sizes: number[] = []
  for (let i = 0; i < order.length; i++) {
    const song = order[i]
    if (!matched[song]) continue
    const cover = index.coverOf[song]
    if (place[cover] < 0) {
      place[cover] = covers.push(cover) - 1
      sizes.push(0)
    }
    sizes[place[cover]]++
  }
  const starts = new Int32Array(covers.length + 1)
  sizes.forEach((n, i) => (starts[i + 1] = starts[i] + n))
  const next = starts.slice(0, covers.length)
  const songs = new Int32Array(starts[covers.length])
  for (let i = 0; i < order.length; i++) {
    const song = order[i]
    if (matched[song]) songs[next[place[index.coverOf[song]]]++] = song
  }
  return { covers: Int32Array.from(covers), starts, songs }
}

/** Everything a click changes. */
export function runMix(index: LibraryIndex, state: MixState): Evaluation & { wall: Wall } {
  const result = evaluate(index, state)
  return { ...result, wall: wall(index, result.matched, state.arrange) }
}

/** The query as a sentence, in parts to be drawn with a space between them. */
export type Part =
  | { kind: "text"; text: string }
  | { kind: "value"; key: string; group: GroupId; label: string; mode: PickMode }
  | { kind: "join"; group: GroupId; word: "or" | "and"; switchable: boolean }
  | { kind: "search"; q: string }

const LEAD: [GroupId, string][] = [
  ["era", "from the"],
  ["artist", "by"],
  ["playlist", "in"],
  ["tag", "tagged"],
  ["length", "at"],
]

export function sentence(index: LibraryIndex, state: MixState): Part[] {
  const text = (words: string): Part => ({ kind: "text", text: words })
  const value = (key: string, mode: PickMode): Part => {
    const group = groupOf(key)
    const label = index.facets[group].values.find((v) => v.key === key)?.label ?? valueOf(key)
    return { kind: "value", key, group, label, mode }
  }
  const picked = (mode: PickMode) => [...state.picks].filter(([, m]) => m === mode).map(([key]) => key)
  const included = picked(1)
  const listOf = (group: GroupId): Part[] => {
    const word = state.all.has(group) ? "and" : "or"
    const join: Part = { kind: "join", group, word, switchable: GROUPS.some((g) => g.id === group && g.multi) }
    return included.filter((key) => groupOf(key) === group).flatMap((key, i) => [...(i ? [join] : []), value(key, 1)])
  }

  const genres = listOf("genre")
  const parts = genres.length ? genres : [text("everything")]
  for (const [group, lead] of LEAD) {
    const list = listOf(group)
    if (list.length) parts.push(text(lead), ...list)
  }
  const out = picked(-1)
  if (out.length) parts.push(text("without"), ...out.flatMap((key, i) => [...(i ? [text("or")] : []), value(key, -1)]))
  const q = state.q.trim()
  if (q) parts.push(text("matching"), { kind: "search", q })
  return parts
}

/** A reordering of `songs` that avoids one artist twice in a row. The same seed gives the same order. */
export function shuffled(index: LibraryIndex, songs: Int32Array, seed = 7): Int32Array {
  const a = songs.slice()
  const { offsets, codes } = index.facets.artist
  const artist = (song: number) => (offsets[song] < offsets[song + 1] ? codes[offsets[song]] : -1)
  const same = (x: number, y: number) => artist(x) >= 0 && artist(x) === artist(y)
  const swap = (i: number, j: number) => {
    const held = a[i]
    a[i] = a[j]
    a[j] = held
  }
  let r = seed
  for (let i = a.length - 1; i > 0; i--) {
    r = (r * 16807) % 2147483647
    swap(i, r % (i + 1))
  }
  for (let i = 1; i < a.length; i++) {
    if (!same(a[i], a[i - 1])) continue
    let j = i + 1
    while (j < a.length && same(a[j], a[i])) j++
    // nothing but this artist is left, so no later pair can be parted either
    if (j === a.length) break
    swap(i, j)
  }
  return a
}
