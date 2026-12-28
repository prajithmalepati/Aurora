import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

describe("settings when storage is full", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError")
      },
      removeItem: () => {},
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ["setShowTranslation", "showTranslation"],
    ["setTools", "tools"],
    ["setAssistant", "assistant"],
  ] as const)("%s still changes what it says", async (set, field) => {
    const { useSettingsStore } = await import("@/stores/settingsStore")
    const wanted = !useSettingsStore.getState()[field]
    useSettingsStore.getState()[set](wanted)
    expect(useSettingsStore.getState()[field]).toBe(wanted)
  })
})
