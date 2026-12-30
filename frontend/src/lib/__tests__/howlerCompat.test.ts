import type { Howl } from "howler"
import { expect, it, vi } from "vitest"

vi.mock("howler", () => ({ Howl: class {}, Howler: {} }))
import { seekHowl } from "../howlerCompat"

/** A song as Howler keeps it: what it is told while it loads is noted down. */
function howl(loading: boolean, told: string[], starting = false) {
  const queue = told.map((event) => ({ event }))
  const seek = vi.fn((at: number) => void (loading && queue.push({ event: "seek", at } as never)))
  return { howl: { _queue: queue, _playLock: starting, seek } as unknown as Howl, seek, queue }
}

it("goes only to the last place asked for while the song loads, before it is heard", () => {
  const { howl: song, queue } = howl(true, ["play", "volume"])
  for (const at of [5, 10, 15]) seekHowl(song, at)
  expect(queue).toEqual([{ event: "seek", at: 15 }, { event: "play" }, { event: "volume" }])
})

it("leaves a start that is under way in front", () => {
  const { howl: song, queue } = howl(true, ["play"], true)
  for (const at of [5, 10]) seekHowl(song, at)
  expect(queue).toEqual([{ event: "play" }, { event: "seek", at: 10 }])
})

it("does nothing more where the song is there", () => {
  const { howl: song, seek, queue } = howl(false, ["volume"])
  seekHowl(song, 5)
  expect(seek).toHaveBeenCalledExactlyOnceWith(5)
  expect(queue).toEqual([{ event: "volume" }])
})
