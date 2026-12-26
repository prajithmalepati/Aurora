/* The keys as the window hears them, without a page: React runs the hook's effect once. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

const setOverlay = vi.fn()
vi.mock("react", async (real) => ({
  ...(await real<typeof import("react")>()),
  useEffect: (effect: () => void) => void effect(),
  useCallback: (f: unknown) => f,
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, setOverlay],
}))
vi.mock("@/stores/playerStore", async (real) => asHook(await real(), "usePlayerStore"))
vi.mock("@/stores/songStore", () => asHook({ useSongStore: { getState: () => ({ view: { kind: "all-songs" }, setView: vi.fn() }) } }, "useSongStore"))
vi.mock("@/stores/playlistStore", () => asHook({ usePlaylistStore: { getState: () => ({ playlists: [] }) } }, "usePlaylistStore"))
vi.mock("@/lib/toast", () => ({ toast: {} }))
vi.mock("@/night/appStage", () => ({ stage: { lift: vi.fn() } }))

/** A store read without a component around it. */
const asHook = vi.hoisted(() => (module: Record<string, unknown>, name: string) => {
  const store = module[name] as { getState: () => unknown }
  return { ...module, [name]: Object.assign((pick: (s: unknown) => unknown) => pick(store.getState()), store) }
})

const song = (id: number) => ({ id, duration: 200, file_path: `/${id}`, source: "local" }) as Song
let press: (key: string) => void
/** what the element with the focus stands in */
let inside: string | null = null

beforeEach(async () => {
  vi.resetModules()
  setOverlay.mockClear()
  inside = null
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal("document", {
    activeElement: {
      tagName: "BUTTON",
      closest: (selector: string) => (inside && selector.includes(`[role="${inside}"]`) ? {} : null),
      matches: () => false,
    },
  })
  vi.stubGlobal("window", {
    addEventListener: (_: string, heard: (e: unknown) => void) => {
      press = (key) => heard({ key, code: `Key${key.toUpperCase()}`, preventDefault: () => {} })
    },
    removeEventListener: () => {},
  })
})
afterEach(() => vi.unstubAllGlobals())

async function listen() {
  const { useKeyboardShortcuts } = await import("../useKeyboardShortcuts")
  const { usePlayerStore } = await import("@/stores/playerStore")
  // eslint-disable-next-line react-hooks/rules-of-hooks -- React is the stand-in above
  useKeyboardShortcuts()
  return usePlayerStore
}

describe("P", () => {
  it("starts the song again in the engine too", async () => {
    const store = await listen()
    const { registerSeek } = await import("@/lib/seekBridge")
    const seek = vi.fn()
    registerSeek(seek)
    store.getState().playSong(song(1), [song(1), song(2)])
    store.getState().setSeek(20)
    press("p")
    expect(seek).toHaveBeenCalledWith(0)
    expect(store.getState().currentSong?.id).toBe(1)
  })
})

describe("with a dialog open", () => {
  it.each([["dialog"], ["alertdialog"]])("nothing happens behind it (%s)", async (role) => {
    const store = await listen()
    store.getState().playSong(song(1), [song(1), song(2)])
    inside = role
    press("n")
    press("?")
    expect(store.getState().currentSong?.id).toBe(1)
    expect(setOverlay).not.toHaveBeenCalled()
  })

  it("the same keys work without one", async () => {
    const store = await listen()
    store.getState().playSong(song(1), [song(1), song(2)])
    press("n")
    press("?")
    expect(store.getState().currentSong?.id).toBe(2)
    expect(setOverlay).toHaveBeenCalledWith(true)
  })
})
