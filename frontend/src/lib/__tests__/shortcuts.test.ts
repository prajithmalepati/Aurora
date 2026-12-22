import { describe, expect, it } from "vitest"
import { shortcutCategories } from "../shortcuts"

describe("the list of shortcuts", () => {
  const all = shortcutCategories("Ctrl").flatMap((c) => c.shortcuts)
  it("says that the arrows seek and that N and P skip", () => {
    expect(all.find((s) => s.keys === "←  →")?.action).toBe("Seek 5s back / forward")
    expect(all.find((s) => s.keys === "N")?.action).toBe("Next song")
    expect(all.find((s) => s.keys === "P")?.action).toBe("Previous song")
  })
  it("names every key combination once", () => {
    expect(new Set(all.map((s) => s.keys)).size).toBe(all.length)
  })
})
