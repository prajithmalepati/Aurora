import { afterEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import { PlayerBar } from "../PlayerBar"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))

const lift = vi.hoisted(() => vi.fn())
const shown = vi.hoisted(() => ({ lifted: false, flat: false }))
vi.mock("@/night/appStage", () => ({ stage: { lift, setMini() {}, setGlass() {} } }))
vi.mock("@/night/stage", () => ({
  useStage: Object.assign((pick: (s: unknown) => unknown) => pick(shown), { subscribe() {}, getState: () => shown }),
}))
vi.mock("@/night/Cover", () => ({ Cover: () => null }))
vi.mock("@/hooks/useAudioPlayer", () => ({ useAudioPlayer: () => ({ seekTo() {} }) }))
vi.mock("@/components/player/PlayerSeek", () => ({ PlayerSeek: () => null }))
vi.mock("@/components/player/QueuePanel", () => ({ QueuePanel: () => null }))
vi.mock("@/components/lyrics/LyricsButton", () => ({ LyricsButton: () => null }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const song = { id: 1, title: "Song", artist: "A", file_path: "/a.flac", source: "local", tags: [], playlists: [] } as unknown as Song
const bar = (currentSong: Song | null) => {
  usePlayerStore.setState({ currentSong })
  return draw(<PlayerBar />)
}

afterEach(async () => {
  await takeDown()
  shown.lifted = false
  lift.mockClear()
})

describe("the button under the player bar", () => {
  it("is one, opens the song page and closes it", async () => {
    const drawn = await bar(song)
    expect(drawn.all((props) => props.className === "night-open")).toHaveLength(1)
    await drawn.press("Open Now Playing")
    expect(lift).toHaveBeenLastCalledWith(true)
    shown.lifted = true
    await act(async () => usePlayerStore.setState({ currentSong: { ...song } }))
    await drawn.press("Close Now Playing")
    expect(lift).toHaveBeenLastCalledWith(false)
  })

  it("is not there when nothing plays, but still closes a song page that is open", async () => {
    expect((await bar(null)).button("Open Now Playing")).toBeUndefined()
    const gone = { ...song, file_path: null, source: "local" } as unknown as Song
    expect((await bar(gone)).button("Open Now Playing")).toBeUndefined()
    shown.lifted = true
    expect((await bar(gone)).button("Close Now Playing")).toBeDefined()
  })
})
