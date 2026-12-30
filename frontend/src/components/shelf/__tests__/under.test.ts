import { describe, expect, it } from "vitest"
import { under, type Heads } from "../under"

const page: Heads = { pad: 0, tall: 300, head: 68, line: 0, headings: 34, headTop: 300, headingsTop: 368, viewTop: 0 }

describe("what of a scrolled page is covered", () => {
  it("goes down to the headings when they stand under the head, else to the head", () => {
    expect(under(page)).toEqual({ to: 402, whole: 402 })
    expect(under({ ...page, headingsTop: 390 })).toEqual({ to: 368, whole: 402 })
    expect(under({ ...page, headings: 0, headingsTop: null })).toEqual({ to: 368, whole: 368 })
  })

  it("is the same while the page is still rising to its place", () => {
    expect(under({ ...page, headTop: 310, headingsTop: 378 })).toEqual({ to: 402, whole: 402 })
  })

  it("begins at the top of the window where a narrow one keeps room for the menu button", () => {
    const narrow = { ...page, pad: 56, headTop: 356, headingsTop: 424 }
    expect(under(narrow)).toEqual({ to: 458, whole: 458 })
    expect(under({ ...narrow, headingsTop: 440 })).toEqual({ to: 424, whole: 458 })
  })

  it("counts a line of tools that stays", () => {
    expect(under({ ...page, line: 40, headingsTop: 408 })).toEqual({ to: 442, whole: 442 })
  })

  it("counts what is left of a head without covers, whose upper part is scrolled away", () => {
    const flat = { ...page, tall: -20, head: 96, headTop: -20, headingsTop: 76 }
    expect(under(flat)).toEqual({ to: 110, whole: 110 })
    expect(under({ ...flat, headingsTop: 130 })).toEqual({ to: 76, whole: 110 })
  })
})
