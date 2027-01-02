import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  })
  return data
}

const store = async () => (await import("../settingsStore")).useSettingsStore

beforeEach(() => vi.resetModules())
afterEach(() => vi.unstubAllGlobals())

const DEFAULTS = { pulse: "soft", coverBass: true, floorCovers: true, coversAbove: true, aurora: "ribbons", skyAround: false, auroraBrightness: 100, dimWhenIdle: true }

describe("look and motion settings", () => {
  it("have the designed look by default, also on garbage", async () => {
    stubStorage({ "aurora-pulse": '"loud"', "aurora-brightness": '"x"', "aurora-dim-idle": "{", "aurora-sky-around": "1", "aurora-sky-kind": '"velvet"' })
    expect((await store()).getState()).toMatchObject(DEFAULTS)
  })

  it("have the aurora behind lists on a phone, until it is switched off", async () => {
    stubStorage()
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} })
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 16)" })
    const s = (await store()).getState()
    expect(s.skyAround).toBe(true)
    s.setSkyAround(false)
    vi.resetModules()
    expect((await store()).getState().skyAround).toBe(false)
  })

  it("are kept", async () => {
    stubStorage()
    const s = (await store()).getState()
    s.setPulse("off")
    s.setCoverBass(false)
    s.setFloorCovers(false)
    s.setCoversAbove(false)
    s.setAurora("curtains")
    s.setSkyAround(true)
    s.setAuroraBrightness(500)
    s.setDimWhenIdle(false)
    vi.resetModules()
    expect((await store()).getState()).toMatchObject({
      pulse: "off",
      coverBass: false,
      floorCovers: false,
      coversAbove: false,
      aurora: "curtains",
      skyAround: true,
      auroraBrightness: 150,
      dimWhenIdle: false,
    })
  })
})
