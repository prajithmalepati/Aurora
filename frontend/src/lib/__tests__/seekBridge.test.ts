import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })

const { goBack, registerSeek } = await import("@/lib/seekBridge")
const { usePlayerStore } = await import("@/stores/playerStore")
const { useSettingsStore } = await import("@/stores/settingsStore")

const song = (id: number, extra: Partial<Song> = {}) =>
  ({ id, duration: 200, file_path: `/${id}`, source: "local", ...extra }) as Song
const cut = song(2, { start_time_ms: 60_000, end_time_ms: 120_000 })
const player = () => usePlayerStore.getState()

describe("Previous", () => {
  // as the player's own seek: the store hears of it too
  const seek = vi.fn((to: number) => player().setSeek(to))
  beforeEach(() => {
    seek.mockClear()
    registerSeek(seek)
    useSettingsStore.setState({ respectTrims: true })
    usePlayerStore.setState({ queueHistory: [], currentSong: null, queue: [] })
  })
  afterEach(() => registerSeek(null))

  it("starts the song again after 3 seconds, in what sounds and not only in the bar", () => {
    player().playSong(song(1), [song(1), song(3)])
    player().setSeek(20)
    goBack()
    expect(seek.mock.calls).toEqual([[0]])
    expect(player().currentSong?.id).toBe(1)
  })

  it("also starts the first song of the queue again within 3 seconds", () => {
    player().playSong(song(1), [song(1), song(3)])
    player().setSeek(2)
    goBack()
    expect(seek.mock.calls).toEqual([[0]])
  })

  it("starts a cut song at its cut, and a second press goes to the song before", () => {
    player().playSong(cut, [song(1), cut])
    player().setSeek(80)
    goBack()
    expect(seek.mock.calls).toEqual([[60]])
    expect(player()).toMatchObject({ currentSong: { id: 2 }, seek: 60 })
    player().setSeek(61)
    goBack()
    expect(player().currentSong?.id).toBe(1)
  })

  it("starts it at 0 where cuts are not used", () => {
    useSettingsStore.setState({ respectTrims: false })
    player().playSong(cut, [song(1), cut])
    player().setSeek(80)
    goBack()
    expect(seek.mock.calls).toEqual([[0]])
  })
})
