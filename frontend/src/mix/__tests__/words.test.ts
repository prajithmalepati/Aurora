import { describe, expect, it } from "vitest"
import { ruleInWords } from "../words"

const words = (query: string) => ruleInWords(query, ["calm", "long drive"], ["Evening walk"])

describe("ruleInWords", () => {
  it("says a rule as Mix says it", () => {
    expect(words("artist:chopin")).toBe("everything by chopin")
    expect(words('(genre:"Jazz" OR genre:"Soul") AND year:1990..1999')).toBe("Jazz or Soul from the 1990s")
    expect(words('"long drive" AND duration:<180')).toBe("everything tagged long drive at under 3 min")
    expect(words('"Evening walk" AND NOT calm')).toBe("everything in Evening walk without calm")
  })

  it("has no words for what Mix cannot pick", () => {
    for (const query of ["played:>5", "calm OR artist:Bach", "calm long", "unknowntag", "year:1990..1995", ""]) {
      expect(words(query), query).toBeNull()
    }
  })
})
