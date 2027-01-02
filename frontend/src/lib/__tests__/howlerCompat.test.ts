import type { Howl } from "howler"
import { expect, it, vi } from "vitest"

vi.mock("howler", () => ({ Howl: class {}, Howler: {} }))
import { placeOf, seekHowl, setHowlVolume, workOff } from "../howlerCompat"

/** A song as Howler keeps it: what it is told while it loads is noted down. */
function howl(loading: boolean, told: string[], starting = false) {
  const queue = told.map((event) => ({ event }))
  const seek = vi.fn((at?: number) => (at === undefined ? 3 : void (loading && queue.push({ event: "seek" }))))
  return { howl: { _queue: queue, _playLock: starting, seek } as unknown as Howl, seek, queue }
}

it("goes only to the last place asked for while the song loads, before it is heard", () => {
  const { howl: song, queue } = howl(true, ["play", "volume"])
  for (const at of [5, 10, 15]) seekHowl(song, at)
  expect(queue).toEqual([{ event: "seek", to: 15 }, { event: "play" }, { event: "volume" }])
})

it("leaves a start that is under way in front", () => {
  const { howl: song, queue } = howl(true, ["play"], true)
  for (const at of [5, 10]) seekHowl(song, at)
  expect(queue).toEqual([{ event: "play" }, { event: "seek", to: 10 }])
})

it("does nothing more where the song is there", () => {
  const { howl: song, seek, queue } = howl(false, ["volume"])
  seekHowl(song, 5)
  expect(seek).toHaveBeenCalledExactlyOnceWith(5)
  expect(queue).toEqual([{ event: "volume" }])
})

it("is where it is about to jump to, so that the next jump counts from there", () => {
  const { howl: song, queue } = howl(true, ["play"], true)
  expect(placeOf(song)).toBe(3)
  seekHowl(song, 0)
  expect(placeOf(song)).toBe(0)
  for (let i = 0; i < 4; i++) seekHowl(song, placeOf(song) + 5)
  expect(placeOf(song)).toBe(20)
  // the jump is done
  queue.pop()
  expect(placeOf(song)).toBe(3)
})

it("is told only the last loudness while it waits, where the first one stood", () => {
  const queue = ["volume", "play", "seek", "volume"].map((event) => ({ event, to: undefined as number | undefined }))
  const song = { _queue: queue, volume: (to: number) => void queue.push({ event: "volume", to }) } as unknown as Howl
  setHowlVolume(song, 0.4)
  setHowlVolume(song, 0.5)
  expect(queue.map(({ event, to }) => [event, to])).toEqual([["volume", 0.5], ["play", undefined], ["seek", undefined]])
})

it("does what was asked of it while it began, once it has begun", () => {
  const begun = (over: object) => {
    const _loadQueue = vi.fn()
    workOff({ _queue: [{ event: "volume" }], _playLock: false, _loadQueue, ...over } as unknown as Howl)
    return _loadQueue.mock.calls.length
  }
  expect([begun({}), begun({ _queue: [] }), begun({ _playLock: true })]).toEqual([1, 0, 0])
})
