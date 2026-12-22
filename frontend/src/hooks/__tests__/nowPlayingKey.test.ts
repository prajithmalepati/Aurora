import { describe, expect, it } from "vitest"
import { nowPlayingKey } from "../nowPlayingKey"

const key = (code: string, over: object = {}) => ({
  code,
  key: code === "Escape" ? "Escape" : "f",
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  ...over,
})
const at = { open: false, hasSong: true, covered: false }

describe("nowPlayingKey", () => {
  it("opens and closes with F", () => {
    expect(nowPlayingKey(key("KeyF"), at)).toBe(true)
    expect(nowPlayingKey(key("KeyF"), { ...at, open: true })).toBe(false)
  })

  it("goes by the typed letter, and by the place where the layout has no Latin ones", () => {
    expect(nowPlayingKey(key("KeyT", { key: "f" }), at)).toBe(true)
    expect(nowPlayingKey(key("KeyF", { key: "u" }), at)).toBeNull()
    expect(nowPlayingKey(key("KeyF", { key: "а" }), at)).toBe(true)
  })

  it("leaves F alone with a modifier, or with no song to show", () => {
    for (const mod of ["ctrlKey", "metaKey", "altKey"]) {
      expect(nowPlayingKey(key("KeyF", { [mod]: true }), at)).toBeNull()
    }
    expect(nowPlayingKey(key("KeyF"), { ...at, hasSong: false })).toBeNull()
  })

  it("closes with Escape, unless something lies over it", () => {
    expect(nowPlayingKey(key("Escape"), { ...at, open: true })).toBe(false)
    expect(nowPlayingKey(key("Escape"), { ...at, open: true, covered: true })).toBeNull()
    expect(nowPlayingKey(key("Escape"), at)).toBeNull()
    expect(nowPlayingKey(key("Escape", { defaultPrevented: true }), { ...at, open: true })).toBeNull()
  })
})
