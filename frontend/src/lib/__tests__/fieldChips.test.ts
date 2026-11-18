import { describe, it, expect } from "vitest"
import {
  FIELDS, buildTerm, buildQueryTerm, parseTerm, labelFor, labelForTerm, operatorsFor,
  type FieldSpec,
} from "@/lib/fieldChips"
import { addFieldTerm, cycleFieldTerm, removeFieldTerm, parseFieldTerms, toggleAtom } from "@/lib/chipState"

describe("buildTerm", () => {
  const cases: Array<[FieldSpec, string]> = [
    [{ field: "played", op: "gt", n: 5 }, "played:>5"],
    [{ field: "played", op: "gte", n: 5 }, "played:>=5"],
    [{ field: "played", op: "lt", n: 5 }, "played:<5"],
    [{ field: "played", op: "lte", n: 5 }, "played:<=5"],
    [{ field: "tagcount", op: "eq", n: 0 }, "tagcount:0"],
    [{ field: "year", op: "between", a: 1990, b: 1999 }, "year:1990..1999"],
    [{ field: "last_played", op: "within", n: 30, unit: "d" }, "last_played:<30d"],
    [{ field: "added", op: "older", n: 1, unit: "y" }, "added:>1y"],
    [{ field: "last_played", op: "never" }, "last_played:never"],
    [{ field: "genre", op: "contains", text: "jazz" }, "genre:jazz"],
    [{ field: "artist", op: "contains", text: "aphex twin" }, 'artist:"aphex twin"'],
    [{ field: "genre", op: "contains", text: "drum & bass" }, 'genre:"drum & bass"'],
  ]
  for (const [spec, term] of cases) {
    it(`${term}`, () => expect(buildTerm(spec)).toBe(term))
  }
  it("refuses what the engine cannot take", () => {
    expect(buildTerm({ field: "played", op: "gt", n: -1 })).toBeNull()
    expect(buildTerm({ field: "played", op: "gt", n: 1.5 })).toBeNull()
    expect(buildTerm({ field: "year", op: "between", a: 2000, b: 1990 })).toBeNull()
    expect(buildTerm({ field: "added", op: "within", n: 0, unit: "d" })).toBeNull()
    expect(buildTerm({ field: "artist", op: "contains", text: 'a"b' })).toBeNull()
    expect(buildTerm({ field: "artist", op: "contains", text: "  " })).toBeNull()
  })
  it("excluded terms carry NOT", () => {
    expect(buildQueryTerm({ spec: { field: "played", op: "gt", n: 5 }, negated: true })).toBe("NOT played:>5")
  })
})

describe("parseTerm inverts buildTerm", () => {
  const specs: FieldSpec[] = [
    { field: "played", op: "gt", n: 5 },
    { field: "duration", op: "gte", n: 360 },
    { field: "bitrate", op: "lt", n: 128 },
    { field: "samplerate", op: "lte", n: 44100 },
    { field: "bitdepth", op: "eq", n: 24 },
    { field: "track", op: "eq", n: 1 },
    { field: "tagcount", op: "eq", n: 0 },
    { field: "year", op: "between", a: 1990, b: 1999 },
    { field: "last_played", op: "within", n: 2, unit: "w" },
    { field: "added", op: "older", n: 6, unit: "m" },
    { field: "last_played", op: "never" },
    { field: "format", op: "contains", text: "flac" },
    { field: "artist", op: "contains", text: "aphex twin" },
    { field: "title", op: "contains", text: "it's" },
  ]
  for (const spec of specs) {
    for (const negated of [false, true]) {
      it(`${JSON.stringify(spec)} negated=${negated}`, () => {
        const term = buildQueryTerm({ spec, negated }) as string
        expect(parseTerm(term)).toEqual({ spec, negated })
      })
    }
  }
  it("is case-insensitive on field names and accepts =N", () => {
    expect(parseTerm('ARTIST:"Aphex Twin"')?.spec).toEqual({ field: "artist", op: "contains", text: "Aphex Twin" })
    expect(parseTerm("played:=3")?.spec).toEqual({ field: "played", op: "eq", n: 3 })
  })
  it("rejects what it cannot model", () => {
    for (const bad of ["played:never", "added:never", "played:abc", "foo:1", "played:", "year:2000..1990", "last_played:<0d"]) {
      expect(parseTerm(bad)).toBeNull()
    }
  })
})

describe("labels", () => {
  const L = (t: string) => labelForTerm(t)
  it("reads like a sentence", () => {
    expect(L("played:>5")).toBe("Played more than 5 times")
    expect(L("played:1")).toBe("Played exactly 1 time")
    expect(L("played:2..4")).toBe("Played 2 to 4 times")
    expect(L("last_played:never")).toBe("Last played: never")
    expect(L("last_played:<30d")).toBe("Last played in the last 30 days")
    expect(L("added:<30d")).toBe("Added in the last 30 days")
    expect(L("added:>1y")).toBe("Added more than 1 year ago")
    expect(L("genre:jazz")).toBe("Genre contains jazz")
    expect(L('artist:"aphex twin"')).toBe("Artist contains aphex twin")
    expect(L("year:1990..1999")).toBe("Year between 1990 and 1999")
    expect(L("duration:>360")).toBe("Duration more than 6:00")
    expect(L("bitrate:>=320")).toBe("Bitrate at least 320 kbps")
    expect(L("tagcount:0")).toBe("Number of tags exactly 0")
    expect(L("NOT genre:jazz")).toBe("Genre contains jazz")
  })
  it("every field has a label and operators", () => {
    for (const f of FIELDS) {
      expect(f.label.length).toBeGreaterThan(0)
      expect(operatorsFor(f.id).length).toBeGreaterThan(0)
    }
    expect(operatorsFor("added").map((o) => o.id)).toEqual(["within", "older"])
    expect(operatorsFor("last_played").map((o) => o.id)).toContain("never")
  })
  it("labelFor works from a spec", () => {
    expect(labelFor({ field: "played", op: "lte", n: 3 })).toBe("Played at most 3 times")
  })
})

describe("chipState field-term helpers", () => {
  const atoms = ["rock", "gym"]
  it("adds, keeps order, and cycles in place", () => {
    let q = addFieldTerm("rock", "played:>5", atoms)
    q = addFieldTerm(q, "genre:jazz", atoms)
    expect(q).toBe("rock AND played:>5 AND genre:jazz")
    q = cycleFieldTerm(q, "played:>5", atoms) as string
    expect(q).toBe("rock AND NOT played:>5 AND genre:jazz")
    expect(parseFieldTerms(q, atoms).terms).toEqual(["NOT played:>5", "genre:jazz"])
    q = cycleFieldTerm(q, "NOT played:>5", atoms) as string
    expect(q).toBe("rock AND genre:jazz")
  })
  it("position is stable while tag chips toggle around it", () => {
    const q = toggleAtom("played:>5 AND genre:jazz", "gym", atoms) as string
    expect(parseFieldTerms(q, atoms).terms).toEqual(["played:>5", "genre:jazz"])
  })
  it("ignores a duplicate and removes by term", () => {
    expect(addFieldTerm("played:>5", "played:>5", atoms)).toBe("played:>5")
    expect(removeFieldTerm("rock AND played:>5", "played:>5", atoms)).toBe("rock")
  })
  it("custom mode: add appends with AND, cycle declines", () => {
    expect(addFieldTerm("rock OR gym", "played:>5", atoms)).toBe("rock OR gym AND played:>5")
    expect(cycleFieldTerm("rock OR played:>5", "played:>5", atoms)).toBeNull()
  })
})
