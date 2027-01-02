/// <reference types="node" />
import { describe, it, expect } from "vitest"
import { execFileSync } from "child_process"
import { buildIndex } from "../index"
import { emptyState, setJoin, type MixState, type PickMode } from "../model"
import { toQuery } from "../query"
import { library } from "./library"
import { filterCheckBin } from "../../lib/__tests__/filterCheck"

// Built by `cargo build -p aurora_core --bin filter_check`, as for the chip round trips.
const BIN = filterCheckBin()
const parses = (query: string) => {
  execFileSync(BIN, [query], { stdio: "pipe", timeout: 5000 })
  return true
}

const index = buildIndex(
  library(
    [
      { genre: "Rock; Hip Hop", artist: "Guns N' Roses", tags: [1, 2, 3, 4], playlists: [1, 2, 3] },
      { genre: '12" Mix', artist: 'The "Best"', tags: [5, 6, 7], year: 1995 },
      { genre: `7" 'n' 12"`, artist: "AC/DC (live) & | ~", year: 2001 },
    ],
    ["gym", "late night", "and", "QTAG0", 'say "hi"', `both ' "`, "a,b"],
    ["Road", "x, y", "Gym"],
  ),
)
const state = (picks: [string, PickMode][], extra: Partial<MixState> = {}): MixState => ({
  ...emptyState(),
  picks: new Map(picks),
  ...extra,
})
const query = (picks: [string, PickMode][], extra: Partial<MixState> = {}) => toQuery(state(picks, extra), index)

describe("toQuery", () => {
  it("is empty with nothing picked", () => {
    expect(query([])).toEqual({ query: "", inexact: [] })
  })

  it("joins groups with AND, choices with OR, and leaves out with NOT", () => {
    const out = query([["era:1990s", 1], ["era:2000s", 1], ["length:mid", 1], ["tag:2", -1]])
    expect(out.query).toBe('(year:1990..1999 OR year:2000..2009) AND NOT "late night" AND duration:180..300')
    expect(out.inexact).toEqual([])
    expect(parses(out.query)).toBe(true)
  })

  it("asks for all of a group when told to", () => {
    const out = toQuery(setJoin(state([["genre:rock", 1], ["genre:hip hop", 1]]), "genre", true), index)
    expect(out.query).toBe('genre:"Rock" AND genre:"Hip Hop"')
    expect(parses(out.query)).toBe(true)
  })

  it("says unknown year and both length ends exactly", () => {
    const out = query([["era:unknown", 1], ["length:short", -1], ["length:long", -1]])
    expect(out.query).toBe("NOT year:>0 AND NOT duration:<180 AND NOT duration:>300")
    expect(query([["era:unknown", -1]]).query).toBe("year:>0")
    expect(parses(out.query)).toBe(true)
  })

  it("warns that genre and artist match by contains", () => {
    const out = query([["genre:rock", 1], ["artist:gunsn'roses", -1]])
    expect(out.query).toBe(`genre:"Rock" AND NOT (artist:"Guns N' Roses" OR albumartist:"Guns N' Roses")`)
    expect(out.inexact).toHaveLength(2)
    expect(out.inexact.join(" ")).toMatch(/Genre.*contains.*Artist.*contains/)
    expect(parses(out.query)).toBe(true)
  })

  it("asks for every word in one of the three fields", () => {
    const out = query([], { q: " toto  café " })
    expect(out.query).toBe(
      '(title:"toto" OR artist:"toto" OR album:"toto") AND (title:"café" OR artist:"café" OR album:"café")',
    )
    expect(out.inexact).toHaveLength(1)
    expect(out.inexact[0]).toMatch(/accents/)
    expect(out.inexact[0]).not.toMatch(/one at a time/)
    expect(parses(out.query)).toBe(true)
  })

  it("leaves out only the word it cannot write", () => {
    const out = query([], { q: `toto '"` })
    expect(out.query).toBe('(title:"toto" OR artist:"toto" OR album:"toto")')
    expect(out.inexact.join(" ")).toMatch(/left out/)
  })

  it("keeps a long search within the parser's limit", () => {
    const out = query([], { q: "one two three four five six" })
    expect(out.query).toContain("(title:one | artist:one | album:one) & (title:two")
    expect(out.inexact).toHaveLength(1)
    expect(parses(out.query)).toBe(true)
  })

  it("quotes every name the parser could misread", () => {
    for (const [key, written] of [
      ["tag:1", "gym"],
      ["tag:3", '"and"'],
      ["tag:4", '"QTAG0"'],
      ["tag:5", `'say "hi"'`],
      ['genre:12" mix', `genre:'12" Mix'`],
      ['artist:the"best"', `(artist:'The "Best"' OR albumartist:'The "Best"')`],
      ["artist:ac/dc(live)&|~", '(artist:"AC/DC (live) & | ~" OR albumartist:"AC/DC (live) & | ~")'],
    ]) {
      const out = query([[key, 1]])
      expect(out.query).toBe(written)
      expect(parses(out.query)).toBe(true)
    }
  })

  it("asks for an artist in every way the name is written", () => {
    const written = buildIndex(library([{ artist: "a.r. rahman" }, { artist: "A.R. Rahman" }, { artist: "A. R. Rahman, Chitra" }]))
    const out = toQuery(state([["artist:arrahman", 1], ["artist:chitra", -1]]), written)
    expect(out.query).toBe('(artist:"A.R. Rahman" OR albumartist:"A.R. Rahman" OR artist:"A. R. Rahman" OR albumartist:"A. R. Rahman") AND NOT (artist:"Chitra" OR albumartist:"Chitra")')
    expect(parses(out.query)).toBe(true)
  })

  it("leaves out names it cannot write, and says so", () => {
    for (const key of ["tag:6", "tag:7", "playlist:2", `genre:7" 'n' 12"`, "tag:99"]) {
      const out = query([[key, 1], ["era:1990s", 1]])
      expect(out.query).toBe("year:1990..1999")
      expect(out.inexact.join(" ")).toMatch(/left out/)
    }
    expect(query([], { q: `'"` })).toMatchObject({ query: "" })
  })

  it("warns when a tag and a playlist share a name", () => {
    expect(query([["tag:1", 1]]).inexact.join(" ")).toMatch(/playlist.*Gym|Gym.*playlist/i)
    expect(query([["playlist:3", 1]]).inexact).toHaveLength(1)
    expect(query([["playlist:1", 1]]).inexact).toEqual([])
  })

  it("uses the short operators when the words would pass the parser's limit", () => {
    const many = buildIndex(library([{ genre: Array.from({ length: 30 }, (_, i) => `g${i}`).join(";") }]))
    const picks = many.facets.genre.values.map((v): [string, PickMode] => [v.key, -1])
    const out = toQuery(state(picks), many)
    expect(out.query).toContain("~genre:g0 & ~genre:g1")
    expect(out.inexact).toHaveLength(1)
    expect(parses(out.query)).toBe(true)
  })

  it("says when the query is too long even so", () => {
    const many = buildIndex(library([{ genre: Array.from({ length: 60 }, (_, i) => `g${i}`).join(";") }]))
    const picks = many.facets.genre.values.map((v): [string, PickMode] => [v.key, 1])
    const out = toQuery(state(picks), many)
    expect(out.inexact.join(" ")).toMatch(/too long/)
    expect(() => parses(out.query)).toThrow()
  })
})
