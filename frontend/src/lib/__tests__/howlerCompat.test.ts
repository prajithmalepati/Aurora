import type { Howl } from "howler"
import { expect, it, vi } from "vitest"

vi.mock("howler", () => ({ Howl: class {}, Howler: {} }))
import { placeOf, seekHowl } from "../howlerCompat"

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
