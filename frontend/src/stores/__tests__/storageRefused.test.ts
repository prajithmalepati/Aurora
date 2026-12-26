/* Storage that is full, refused, or holds something else than Aurora wrote. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let saved: Record<string, string> = {}
const refuse = () => { throw new Error("refused") }
const put = (storage: Partial<Storage>) => vi.stubGlobal("localStorage", {
  getItem: (k: string) => saved[k] ?? null,
  setItem: (k: string, v: string) => void (saved[k] = v),
  removeItem: (k: string) => void delete saved[k],
  ...storage,
})

beforeEach(() => {
  vi.resetModules()
  saved = {}
})
afterEach(() => vi.unstubAllGlobals())

const player = async () => (await import("../playerStore")).usePlayerStore
const settings = async () => (await import("../settingsStore")).useSettingsStore

describe("the storage", () => {
  it("does not hold up the volume when it takes nothing", async () => {
    put({ setItem: refuse })
    const s = await player()
    s.getState().setVolume(0.4)
    expect(s.getState().volume).toBe(0.4)
    s.getState().toggleMute()
    expect(s.getState().volume).toBe(0)
    s.getState().toggleMute()
    expect(s.getState().volume).toBe(0.4)
  })

  it("does not hold up a setting when it takes nothing", async () => {
    put({ setItem: refuse })
    const s = await settings()
    const now = s.getState()
    now.setPulse("off")
    now.setCrossfadeEnabled(false)
    now.setCrossfadeDuration(9)
    now.setRespectTrims(false)
    now.setAudioEngine("native")
    now.zoomIn()
    expect(s.getState()).toMatchObject({
      pulse: "off", crossfadeEnabled: false, crossfadeDuration: 9, respectTrims: false, audioEngine: "native", zoomLevel: 110,
    })
    now.zoomReset()
    expect(s.getState().zoomLevel).toBe(100)
  })

  it("lets the assistant's door read its setting the moment it opens", async () => {
    put({})
    const s = await settings()
    let read: string | undefined
    s.subscribe(() => { read = saved["aurora-assistant"] })
    s.getState().setAssistant(true)
    expect(read).toBe("true")
  })

  it("may give nothing either: Aurora starts as new", async () => {
    put({ getItem: refuse, setItem: refuse, removeItem: refuse })
    const s = await player()
    expect(s.getState().volume).toBe(0.7)
    await expect(s.getState().restoreQueueFromServer()).resolves.toBeUndefined()
    expect(() => s.getState().restoreQueue([])).not.toThrow()
    expect((await settings()).getState().crossfadeDuration).toBe(5)
  })
})

describe("something else in the storage", () => {
  it("is not a queue", async () => {
    put({})
    saved["aurora-queue-v1"] = "null"
    const s = await player()
    await expect(s.getState().restoreQueueFromServer()).resolves.toBeUndefined()
    expect(() => s.getState().restoreQueue([])).not.toThrow()
  })

  it("leaves a queue without its old order unshuffled, so that it cannot be lost", async () => {
    put({})
    saved["aurora-queue-v1"] = JSON.stringify({ queueIds: [1], originalQueueIds: [], currentSongId: 1, currentIndex: 0, seek: 0, repeatMode: "none", shuffle: "yes", queuePlaylistId: "x" })
    const s = await player()
    s.getState().restoreQueue([{ id: 1, duration: 10, file_path: "/1", source: "local" } as never])
    expect(s.getState()).toMatchObject({ isShuffled: false, queuePlaylistId: null, queue: [{ id: 1 }] })
  })

  it("is not a setting: the default is taken", async () => {
    put({})
    Object.assign(saved, {
      "aurora-xfade-enabled": '"yes"', "aurora-xfade-duration": '"long"', "aurora-xfade-curve": "7", "aurora-rg-mode": "3",
      "aurora-respect-trims": "null", "aurora-continue-playback": "{}", "aurora-zoom": "null", "aurora-equalizer": "null",
    })
    expect((await settings()).getState()).toMatchObject({
      crossfadeEnabled: true, crossfadeDuration: 5, crossfadeCurve: "equalpower", replaygainMode: "track",
      respectTrims: true, continuePlayback: true, zoomLevel: 100, equalizer: { on: false },
    })
  })
})
