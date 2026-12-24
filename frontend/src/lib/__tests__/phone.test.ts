import { afterEach, describe, expect, it, vi } from "vitest"
import { markPhone, PHONE_QUERY, phoneShape, UPRIGHT_QUERY } from "../phone"

/** A window that answers the queries in `yes`. */
function screen(yes: string[]) {
  const listeners = new Set<() => void>()
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({
      get matches() {
        return yes.includes(query)
      },
      addEventListener: (_: string, f: () => void) => listeners.add(f),
      removeEventListener: (_: string, f: () => void) => listeners.delete(f),
    }),
  })
  return () => listeners.forEach((f) => f())
}

afterEach(() => vi.unstubAllGlobals())

describe("phoneShape", () => {
  it("is nothing for a mouse or a wide window", () => {
    screen([UPRIGHT_QUERY])
    expect(phoneShape()).toBeNull()
  })

  it("tells a phone held upright from one on its side", () => {
    screen([PHONE_QUERY, UPRIGHT_QUERY])
    expect(phoneShape()).toBe("tall")
    screen([PHONE_QUERY])
    expect(phoneShape()).toBe("wide")
  })

  it("is nothing where there is no window", () => {
    expect(phoneShape()).toBeNull()
  })

  it("asks for touch and less than 960 px", () => {
    expect(PHONE_QUERY).toBe("(pointer: coarse) and (max-width: 959px)")
  })
})

describe("markPhone", () => {
  it("writes the shape on the page and follows it", () => {
    const yes = [PHONE_QUERY, UPRIGHT_QUERY]
    const change = screen(yes)
    const marks = new Map<string, string>()
    const root = {
      setAttribute: (name: string, value: string) => marks.set(name, value),
      removeAttribute: (name: string) => marks.delete(name),
    } as unknown as Element
    const off = markPhone(root)
    expect(marks.get("data-phone")).toBe("tall")
    yes.pop()
    change()
    expect(marks.get("data-phone")).toBe("wide")
    yes.pop()
    change()
    expect(marks.has("data-phone")).toBe(false)
    off()
  })
})
