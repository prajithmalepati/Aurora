import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useMediaSession as runMediaSessionHook } from "@/hooks/useMediaSession"

// The hook only uses effects, so they are collected and run by hand.
const effects: (() => void | (() => void))[] = []
vi.mock("react", () => ({ useEffect: (fn: () => void) => void effects.push(fn) }))

let song: Record<string, unknown>
vi.mock("@/stores/playerStore", () => ({
  usePlayerStore: (select: (s: unknown) => unknown) => select({ currentSong: song, isPlaying: false }),
}))
vi.mock("@/lib/api", () => ({
  getAuroraToken: () => "secret",
  getBaseUrl: () => "http://127.0.0.1:8001",
}))
vi.mock("@/stores/settingsStore", () => ({ useSettingsStore: {} }))
let byShell = false
vi.mock("@/lib/shellMedia", async (original) => ({
  ...(await original<object>()),
  useShellMedia: (select: (s: unknown) => unknown) => select({ shows: byShell }),
}))

const REMOTE = "https://img.example/cover a.jpg"
let published: { artwork: { src: string }[] }[]
let fetchMock: ReturnType<typeof vi.fn>

/** Run the hook's metadata effect and let its fetch settle. */
async function mirror() {
  effects.length = 0
  runMediaSessionHook()
  effects[0]()
  await new Promise((r) => setTimeout(r, 0))
}

beforeEach(() => {
  published = []
  byShell = false
  song = { id: 1, title: "T", artist: "A", album: null, album_art_path: null, artwork_url: REMOTE }
  vi.stubGlobal("MediaMetadata", class {
    constructor(init: { artwork: { src: string }[] }) {
      published.push(init)
      return init
    }
  })
  vi.stubGlobal("navigator", { mediaSession: { metadata: null } })
  fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(["x"]) })
  vi.stubGlobal("fetch", fetchMock)
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:art")
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("useMediaSession artwork", () => {
  it("fetches remote art through the sidecar proxy and publishes only a blob URL", async () => {
    await mirror()
    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:8001/api/addons/artwork?url=${encodeURIComponent(REMOTE)}`,
      { headers: { "X-Aurora-Token": "secret" } },
    )
    expect(published.map((m) => m.artwork)).toEqual([[], [{ src: "blob:art" }]])
    expect(JSON.stringify(published)).not.toMatch(/img\.example|secret/)
  })

  it("omits artwork when the proxy fetch fails", async () => {
    for (const failure of [
      () => Promise.resolve({ ok: false }),
      () => Promise.reject(new Error("offline")),
    ]) {
      published = []
      fetchMock.mockImplementationOnce(failure)
      await mirror()
      expect(published.map((m) => m.artwork)).toEqual([[]])
    }
  })

  it("never fetches or publishes a non-http artwork URL", async () => {
    song.artwork_url = "file:///etc/passwd"
    await mirror()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(published.map((m) => m.artwork)).toEqual([[]])
  })
})

describe("a song of Aurora's own engine", () => {
  it("is not shown by the page, which has no buttons for it either", async () => {
    byShell = true
    const setActionHandler = vi.fn()
    const mediaSession = { metadata: {} as unknown, playbackState: "playing", setActionHandler }
    vi.stubGlobal("navigator", { mediaSession })
    await mirror()
    effects[1]()
    effects[2]()
    expect(mediaSession.metadata).toBeNull()
    expect(mediaSession.playbackState).toBe("none")
    expect(setActionHandler).not.toHaveBeenCalled()
    expect(published).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
