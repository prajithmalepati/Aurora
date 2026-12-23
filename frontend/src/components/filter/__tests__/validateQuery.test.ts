import { describe, it, expect, vi } from "vitest"

// QueryInput pulls in stores that read localStorage at import time; the
// vitest environment here is node, so give them an empty one.
vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
})
const { validateQuery } = await import("../QueryInput")

describe("validateQuery with field terms", () => {
  it("accepts a quoted field value as one term", () => {
    expect(validateQuery('artist:"aphex twin"')).toBe(true)
    expect(validateQuery('artist:"aphex twin" AND played:>5')).toBe(true)
    expect(validateQuery('NOT artist:"aphex twin" OR album:"selected ambient"')).toBe(true)
    expect(validateQuery('(artist:"a b" OR rock) AND NOT gym')).toBe(true)
  })

  it("still rejects genuinely adjacent terms", () => {
    expect(validateQuery('"aphex twin" "other"')).toBe(false)
    expect(validateQuery("rock gym")).toBe(false)
    expect(validateQuery('artist:"aphex twin" AND')).toBe(false)
  })

  it("keeps the previous behaviour for tag queries", () => {
    expect(validateQuery('"late night" AND rock')).toBe(true)
    expect(validateQuery("rock AND")).toBe(false)
    expect(validateQuery("")).toBe(false)
  })
})
