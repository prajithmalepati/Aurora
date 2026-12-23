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

describe("audioEngine setting", () => {
  it("defaults to web", async () => {
    stubStorage()
    const { useSettingsStore } = await import("../settingsStore")
    expect(useSettingsStore.getState().audioEngine).toBe("web")
  })

  it("persists and restores native", async () => {
    const data = stubStorage()
    const { useSettingsStore } = await import("../settingsStore")
    useSettingsStore.getState().setAudioEngine("native")
    expect(data.get("aurora-audio-engine")).toBe('"native"')
    vi.resetModules()
    const again = await import("../settingsStore")
    expect(again.useSettingsStore.getState().audioEngine).toBe("native")
  })

  it("falls back to web on garbage", async () => {
    stubStorage({ "aurora-audio-engine": '"warp"' })
    const { useSettingsStore } = await import("../settingsStore")
    expect(useSettingsStore.getState().audioEngine).toBe("web")
  })
})
