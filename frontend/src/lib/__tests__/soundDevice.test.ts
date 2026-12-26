import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

const invoke = vi.fn<(command: string, args: { on: boolean }) => Promise<void>>(async () => {})
const warning = vi.fn()
let lost: () => void
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args: { on: boolean }) => invoke(command, args) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: () => void) => {
    expect(name).toBe("aurora-device-lost")
    lost = handler
    return () => {}
  },
}))
vi.mock("@/lib/toast", () => ({ toast: { warning } }))
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal("window", { __TAURI_INTERNALS__: {} })

const { watchSoundDevice } = await import("../soundDevice")
const { usePlayerStore } = await import("@/stores/playerStore")

const asked = () => invoke.mock.calls.map(([, args]) => args.on)

describe("the sound device", () => {
  beforeEach(() => {
    invoke.mockClear()
    warning.mockClear()
    usePlayerStore.setState({ isPlaying: false, currentSong: { id: 1, title: "A" } as Song })
  })

  it("is watched only while a song plays", () => {
    const stop = watchSoundDevice()
    usePlayerStore.setState({ isPlaying: true })
    usePlayerStore.setState({ seek: 12 })
    usePlayerStore.setState({ isPlaying: false })
    stop()
    usePlayerStore.setState({ isPlaying: true })
    expect(asked()).toEqual([false, true, false])
  })

  it("pauses the song when it is gone, and says so once", () => {
    const stop = watchSoundDevice()
    usePlayerStore.setState({ isPlaying: true })
    lost()
    expect(usePlayerStore.getState().isPlaying).toBe(false)
    lost()
    expect(usePlayerStore.getState().isPlaying).toBe(false)
    expect(warning).toHaveBeenCalledOnce()
    stop()
  })
})
