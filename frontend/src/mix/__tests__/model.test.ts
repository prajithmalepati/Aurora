import { describe, it, expect } from "vitest"
import { buildIndex, type GroupId, type LibraryIndex } from "../index"
import { emptyState, runMix, sentence, setJoin, setPick, shuffled, GROUPS, type MixState, type Part, type PickMode } from "../model"
import { generated, library, random, type Song } from "./library"

const state = (picks: [string, PickMode][] = [], extra: Partial<MixState> = {}): MixState => ({
  ...emptyState(),
  picks: new Map(picks),
  ...extra,
})
const ids = (index: LibraryIndex, s: MixState) => [...runMix(index, s).wall.songs].map((i) => index.id[i]).sort((a, b) => a - b)
const countOf = (index: LibraryIndex, s: MixState, key: string) => {
  const group = key.slice(0, key.indexOf(":")) as GroupId
  const code = index.facets[group].values.findIndex((v) => v.key === key)
  return runMix(index, s).counts[group][code]
}

const songs: Song[] = [
  { genre: "Rock", artist: "A", year: 1991, duration: 100, tags: [1], playlists: [1] },
  { genre: "Rock; Pop", artist: "B", year: 2001, duration: 200, tags: [1, 2] },
  { genre: "Pop", artist: "C", duration: 400, tags: [2] },
  { artist: null, title: "Café del Mar", album: "Ibiza" },
]
const index = buildIndex(library(songs, ["gym", "late"], ["Road"]))

describe("matching", () => {
  it("has every song when nothing is picked", () => {
    expect(ids(index, state())).toEqual([1, 2, 3, 4])
  })

  it("takes any of a group by default, or all of them", () => {
    const picks: [string, PickMode][] = [["genre:Rock", 1], ["genre:Pop", 1]]
    expect(ids(index, state(picks))).toEqual([1, 2, 3])
    expect(ids(index, setJoin(state(picks), "genre", true))).toEqual([2])
  })

  it("narrows across groups", () => {
    expect(ids(index, state([["genre:Rock", 1], ["era:2000s", 1]]))).toEqual([2])
  })

  it("lets leave-out beat include", () => {
    expect(ids(index, state([["genre:Rock", 1], ["genre:Pop", -1]]))).toEqual([1])
    expect(ids(index, state([["tag:1", 1], ["playlist:1", -1]]))).toEqual([2])
  })

  it("finds songs with no year, and keeps songs with no value when leaving one out", () => {
    expect(ids(index, state([["era:unknown", 1]]))).toEqual([3, 4])
    expect(ids(index, state([["artist:A", -1], ["genre:Pop", -1]]))).toEqual([4])
  })

  it("matches nothing for a value that no song has", () => {
    expect(ids(index, state([["tag:99", 1]]))).toEqual([])
    expect(ids(index, state([["tag:99", -1]]))).toEqual([1, 2, 3, 4])
  })

  it("searches title, artist and album without case or accents", () => {
    expect(ids(index, state([], { q: "  CAFE " }))).toEqual([4])
    expect(ids(index, state([], { q: "ibíza" }))).toEqual([4])
    expect(ids(index, state([], { q: "song 2" }))).toEqual([2])
    expect(ids(index, state([], { q: "zzz" }))).toEqual([])
  })

  it("adds up the duration of the matches", () => {
    expect(runMix(index, state([["genre:Pop", 1]])).duration).toBe(600)
  })
})

describe("counts", () => {
  it("count what clicking the value gives when another of the group is in", () => {
    expect(countOf(index, state([["genre:Rock", 1]]), "genre:Pop")).toBe(3)
    expect(countOf(index, setJoin(state([["genre:Rock", 1]]), "genre", true), "genre:Pop")).toBe(1)
  })

  it("count what including a left-out value gives", () => {
    expect(countOf(index, state([["genre:Pop", -1]]), "genre:Pop")).toBe(2)
  })

  it("equal the songs after the click, for random states of a generated library", () => {
    const big = buildIndex(generated(600))
    const next = random(3)
    const keys = GROUPS.flatMap((g) => big.facets[g.id].values.map((v) => v.key))
    const byGroup = GROUPS.map((g) => big.facets[g.id].values.map((v) => v.key))
    let checked = 0
    for (let round = 0; round < 150; round++) {
      let s = state([], { q: next() < 0.3 ? "rain" : "" })
      const picks = Math.floor(next() * 5)
      for (let i = 0; i < picks; i++) {
        const group = byGroup[Math.floor(next() * byGroup.length)]
        s = setPick(s, group[Math.floor(next() * Math.min(group.length, 6))], next() < 0.65 ? 1 : -1)
      }
      for (const g of GROUPS) if (g.multi && next() < 0.4) s = setJoin(s, g.id, true)
      for (let i = 0; i < 12; i++) {
        const picked = [...s.picks.keys()]
        const key = i < picked.length ? picked[i] : keys[Math.floor(next() * keys.length)]
        expect(countOf(big, s, key), `${key} ${JSON.stringify([...s.picks])} all=${[...s.all]} q=${s.q}`).toBe(
          runMix(big, setPick(s, key, 1)).count,
        )
        checked++
      }
    }
    expect(checked).toBe(1800)
  })
})

describe("state", () => {
  it("is changed by copying", () => {
    const a = emptyState()
    const b = setPick(a, "genre:Rock", -1)
    expect(a.picks.size).toBe(0)
    expect(b.picks.get("genre:Rock")).toBe(-1)
    expect(setPick(b, "genre:Rock", 0).picks.size).toBe(0)
    expect(setJoin(setJoin(a, "tag", true), "tag", false).all.size).toBe(0)
    expect(setJoin(a, "era", true).all.size).toBe(0)
  })
})

describe("the wall", () => {
  const data = library([
    { album: "Blue", artist: "Zed", year: 2001, color: "oklch(0.5 0.2 250.0)" },
    { album: "Red", artist: "abe", year: 1990, color: "oklch(0.5 0.2 20.0)" },
    { album: "Blue", artist: "Zed", year: 2001, color: "oklch(0.5 0.2 250.0)" },
    { album: "Grey", artist: "Bo", color: "oklch(0.5 0.0800 100.0)" },
    { album: "None", artist: null, year: 1980 },
    { album: "Dark red", artist: "Cy", year: 1995, color: "oklch(0.35 0.2 20.0)" },
  ])
  const index = buildIndex(data)
  const albums = (s: MixState) => {
    const { wall } = runMix(index, s)
    return [...wall.covers].map((c) => index.columns.album[index.coverSong[c]])
  }

  it("sorts covers by colour: hue, then light, then black and white, then unread", () => {
    expect(albums(state())).toEqual(["Dark red", "Red", "Blue", "Grey", "None"])
  })

  it("sorts covers by year with unknown years last", () => {
    expect(albums(state([], { arrange: "year" }))).toEqual(["None", "Red", "Dark red", "Blue", "Grey"])
  })

  it("sorts covers by artist with unknown artists last", () => {
    expect(albums(state([], { arrange: "artist" }))).toEqual(["Red", "Grey", "Dark red", "Blue", "None"])
  })

  it("groups the matching songs under their cover", () => {
    const { wall } = runMix(index, state())
    expect([...wall.starts]).toEqual([0, 1, 2, 4, 5, 6])
    expect([...wall.songs]).toEqual([5, 1, 0, 2, 3, 4])
  })

  it("is empty when nothing matches", () => {
    const { wall } = runMix(index, state([], { q: "zzz" }))
    expect([wall.covers.length, wall.songs.length, ...wall.starts]).toEqual([0, 0, 0])
  })
})

const read = (parts: Part[]) =>
  parts
    .map((p) => (p.kind === "text" ? p.text : p.kind === "join" ? p.word : p.kind === "search" ? `"${p.q}"` : p.label))
    .join(" ")

describe("sentence", () => {
  it("says everything when nothing is picked", () => {
    expect(read(sentence(index, state()))).toBe("everything")
  })

  it("reads the picks in the order of the prototype", () => {
    const s = state(
      [
        ["length:short", 1], ["playlist:1", 1], ["artist:B", 1], ["artist:A", 1], ["era:1990s", 1],
        ["genre:Rock", 1], ["genre:Pop", 1], ["tag:1", 1], ["tag:2", -1], ["era:unknown", -1],
      ],
      { q: " mar " },
    )
    expect(read(sentence(index, s))).toBe(
      'Rock or Pop from the 1990s by B or A in Road tagged gym at Under 3 min without late or Unknown year matching "mar"',
    )
  })

  it("marks the words that switch between any and all", () => {
    const s = setJoin(state([["genre:Rock", 1], ["genre:Pop", 1], ["era:1990s", 1], ["era:2000s", 1]]), "genre", true)
    const joins = sentence(index, s).filter((p) => p.kind === "join")
    expect(joins).toEqual([
      { kind: "join", group: "genre", word: "and", switchable: true },
      { kind: "join", group: "era", word: "or", switchable: false },
    ])
  })

  it("gives each value its key and whether it is left out", () => {
    expect(sentence(index, state([["tag:2", -1]]))).toEqual([
      { kind: "text", text: "everything" },
      { kind: "text", text: "without" },
      { kind: "value", key: "tag:2", group: "tag", label: "late", mode: -1 },
    ])
  })
})

describe("shuffled", () => {
  const big = buildIndex(generated(300))
  const all = runMix(big, emptyState()).wall.songs
  const artist = (i: number) => big.columns.artist[i]

  it("is a repeatable reordering of the same songs", () => {
    const a = shuffled(big, all, 5)
    expect([...a]).toEqual([...shuffled(big, all, 5)])
    expect([...a]).not.toEqual([...all])
    expect([...a].sort((x, y) => x - y)).toEqual([...all].sort((x, y) => x - y))
  })

  it("keeps one artist from playing twice in a row where it can", () => {
    const a = shuffled(big, all, 5)
    const repeats = [...a].filter((s, i) => i && artist(s) !== null && artist(s) === artist(a[i - 1]))
    expect(repeats.length).toBeLessThanOrEqual(1)
  })

  it("finishes quickly when there is only one artist", () => {
    const one = buildIndex(library(Array.from({ length: 20000 }, () => ({ artist: "A" }))))
    const started = performance.now()
    expect(shuffled(one, runMix(one, emptyState()).wall.songs, 9).length).toBe(20000)
    expect(performance.now() - started).toBeLessThan(500)
  })
})
