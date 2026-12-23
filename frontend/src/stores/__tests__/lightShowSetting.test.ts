import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  })
  return data
}

beforeEach(() => vi.resetModules())
afterEach(() => vi.unstubAllGlobals())

describe("light show setting", () => {
  it("defaults to full", async () => {
    stubStorage()
    const { useSettingsStore } = await import("../settingsStore")
    expect(useSettingsStore.getState().lightShow).toBe("full")
  })

  it("persists and restores a choice", async () => {
    const data = stubStorage()
    const { useSettingsStore } = await import("../settingsStore")
    useSettingsStore.getState().setLightShow("off")
    expect(data.get("aurora-light-show")).toBe('"off"')
    vi.resetModules()
    const again = await import("../settingsStore")
    expect(again.useSettingsStore.getState().lightShow).toBe("off")
  })

  it("falls back to full on garbage", async () => {
    stubStorage({ "aurora-light-show": '"disco"' })
    const { useSettingsStore } = await import("../settingsStore")
    expect(useSettingsStore.getState().lightShow).toBe("full")
  })
})
