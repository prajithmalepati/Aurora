import { describe, expect, it, vi } from "vitest"
import type { KeyboardEvent } from "react"
import { onPressKeys } from "../pressKeys"

/** `ring`: reached with the keyboard, not with a click */
const heard = (key: string, { ring = true, inside = false } = {}) => {
  const row = { matches: (selector: string) => selector === ":focus-visible" && ring }
  const press = vi.fn()
  const preventDefault = vi.fn()
  onPressKeys({ key, target: inside ? {} : row, currentTarget: row, preventDefault } as unknown as KeyboardEvent, press)
  return [press.mock.calls.length, preventDefault.mock.calls.length]
}

describe("a row that is pressed with the keyboard", () => {
  it("hears Enter and Space, and the page does not scroll", () => {
    expect(heard("Enter")).toEqual([1, 1])
    expect(heard(" ")).toEqual([1, 1])
  })

  it("leaves Space after a click to play and pause", () => {
    expect(heard(" ", { ring: false })).toEqual([0, 0])
    expect(heard("Enter", { ring: false })).toEqual([1, 1])
  })

  it("leaves other keys, and the buttons in it, alone", () => {
    expect(heard("a")).toEqual([0, 0])
    expect(heard(" ", { inside: true })).toEqual([0, 0])
  })
})
