import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FLAT, PRESETS } from "@/lib/equalizer"

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  })
}

const store = async () => (await import("../settingsStore")).useSettingsStore

beforeEach(() => vi.resetModules())
afterEach(() => vi.unstubAllGlobals())

describe("the equalizer setting", () => {
  it("is off and flat at first, and on anything that is not one", async () => {
    for (const stored of [undefined, "null", "7", "{", '{"on":"yes","gains":[1,2]}', `{"gains":[0,0,0,0,0,0,0,0,0,"x"]}`]) {
      stubStorage(stored === undefined ? {} : { "aurora-equalizer": stored })
      vi.resetModules()
      expect((await store()).getState().equalizer, stored).toEqual({ on: false, gains: FLAT })
    }
  })

  it("is kept, with every band in range", async () => {
    stubStorage()
    ;(await store()).getState().setEqualizer({ on: true, gains: [40, -40, 1.5, 0, 0, 0, 0, 0, 0, 0] })
    vi.resetModules()
    expect((await store()).getState().equalizer).toEqual({ on: true, gains: [12, -12, 1.5, 0, 0, 0, 0, 0, 0, 0] })
  })

  it("has ready-made shapes for all ten bands", () => {
    for (const { name, gains } of PRESETS) expect(gains, name).toHaveLength(10)
  })
})
