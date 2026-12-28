import { describe, expect, it, vi } from "vitest"
import { SmoothClock, type ClockState } from "../clock"

function world(initial: Partial<ClockState> = {}) {
  let now = 0
  const clock = new SmoothClock(() => now)
  let state: ClockState = { songId: 1, seek: 10, playing: true, buffering: false, duration: 200, ...initial }
  clock.set(state)
  return {
    clock,
    wait: (ms: number) => void (now += ms),
    set: (change: Partial<ClockState>) => clock.set((state = { ...state, ...change })),
  }
}

describe("SmoothClock", () => {
  it("adds the time that has passed while playing", () => {
    const w = world()
    w.wait(100)
    expect(w.clock.get()).toBeCloseTo(10.1)
  })

  it("stands at the start of a song that joins later, until it is heard", async () => {
    vi.useFakeTimers({ toFake: ["performance"] })
    const { usePlayerStore } = await import("@/stores/playerStore")
    const { playerPosition } = await import("../playerClock")
    usePlayerStore.setState({ currentSong: { id: 7 } as never, seek: 0, isPlaying: true, isBuffering: false, duration: 200 })
    usePlayerStore.getState().setCrossfading(true, "the one before", true)
    vi.advanceTimersByTime(1200)
    expect(playerPosition()).toBeCloseTo(0)
    usePlayerStore.setState({ joinsLater: false })
    vi.advanceTimersByTime(1200)
    expect(playerPosition()).toBeCloseTo(1.2)
    vi.useRealTimers()
  })

  it("stands still while paused or buffering", () => {
    for (const change of [{ playing: false }, { buffering: true }]) {
      const w = world(change)
      w.wait(500)
      expect(w.clock.get()).toBe(10)
    }
  })

  it("keeps what it showed when paused, even with the store a tick behind", () => {
    const w = world()
    w.wait(200)
    w.set({ playing: false })
    w.wait(1000)
    expect(w.clock.get()).toBeCloseTo(10.2)
    w.set({ seek: 10.15 })
    expect(w.clock.get()).toBeCloseTo(10.2)
  })

  it("never steps back on an ordinary update that comes in a little behind", () => {
    const w = world()
    w.wait(300)
    const shown = w.clock.get()
    w.set({ seek: 10.25 })
    expect(w.clock.get()).toBeCloseTo(shown)
    w.wait(100)
    expect(w.clock.get()).toBeCloseTo(10.35)
  })

  it("follows a seek at once, backwards and forwards", () => {
    const w = world()
    w.wait(100)
    w.set({ seek: 4 })
    expect(w.clock.get()).toBe(4)
    w.set({ seek: 90 })
    expect(w.clock.get()).toBe(90)
  })

  it("follows a small step back of the store, which only a seek makes", () => {
    const w = world()
    w.set({ seek: 9.6 })
    expect(w.clock.get()).toBe(9.6)
  })

  it("starts over with a new song", () => {
    const w = world()
    w.wait(200)
    w.set({ songId: 2, seek: 0 })
    expect(w.clock.get()).toBe(0)
  })

  it("never runs past the duration", () => {
    const w = world({ seek: 199.9 })
    w.wait(800)
    expect(w.clock.get()).toBe(200)
  })

  it("does not run away when the store goes silent", () => {
    const w = world()
    w.wait(60_000)
    expect(w.clock.get()).toBeCloseTo(11.5)
  })
})
