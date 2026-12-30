import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { usePlayerStore } from "@/stores/playerStore"
import { followLevels } from "../followLevels"
import type { Levels } from "../levels"

const base64 = (bytes: number[]) => Buffer.from(bytes).toString("base64")
const reply = (status: number, frames = 0, whole?: boolean) =>
  new Response(JSON.stringify({ data: { hz: 25, frames, levels: base64(Array.from({ length: frames * 3 }, () => 9)), whole } }), { status })
const server = (...answers: (() => Response)[]) => {
  const fetch = vi.fn<(url: string) => Promise<Response>>(async () => (answers.length > 1 ? answers.shift()! : answers[0])())
  vi.stubGlobal("fetch", fetch)
  return fetch
}
const file = (id: number) => ({ id, source: "manual", external_id: null })
const online = (id: number) => ({ id, source: "addon:aurora.youtube", external_id: "row:7" })
/** What is heard of a song, as numbers of frames. */
function heard(song: Parameters<typeof followLevels>[0]) {
  const all: (number | null)[] = []
  return { all, stop: followLevels(song, (levels: Levels | null) => all.push(levels && levels.frames)) }
}

beforeEach(() => {
  vi.useFakeTimers()
  usePlayerStore.setState({ isPlaying: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("followLevels", () => {
  it("asks once for a file, whoever wants to know", async () => {
    const fetch = server(() => reply(200, 4))
    const [one, two] = [heard(file(1)), heard(file(1))]
    await vi.advanceTimersByTimeAsync(20_000)
    const later = heard(file(1))
    await vi.advanceTimersByTimeAsync(20_000)
    expect([one.all, two.all, later.all, fetch.mock.calls.length]).toEqual([[4], [4], [4], 1])
    expect(fetch.mock.calls[0][0]).toContain("/api/songs/1/levels")
  })

  it("remembers that a song has none", async () => {
    const fetch = server(() => reply(404))
    heard(file(2))
    await vi.advanceTimersByTimeAsync(100)
    const again = heard(file(2))
    await vi.advanceTimersByTimeAsync(20_000)
    expect([again.all, fetch.mock.calls.length]).toEqual([[null], 1])
  })

  it("asks again after a failure, once somebody wants to know", async () => {
    const fetch = server(() => reply(500), () => reply(200, 4))
    const first = heard(file(3))
    await vi.advanceTimersByTimeAsync(20_000)
    expect([first.all, fetch.mock.calls.length]).toEqual([[null], 1])
    const next = heard(file(3))
    await vi.advanceTimersByTimeAsync(100)
    expect(next.all).toEqual([4])
  })

  it("follows a song that is still coming until it is all there", async () => {
    const answers = [0, 0, 125, 125, 200].map((frames) => () => reply(200, frames, false))
    const fetch = server(...answers, () => reply(200, 300, true))
    const { all } = heard(online(-4))
    await vi.advanceTimersByTimeAsync(20_000)
    expect([all, fetch.mock.calls.length]).toEqual([[125, 200, 300], 6])
    expect(fetch.mock.calls[0][0]).toContain("/api/addons/aurora.youtube/levels/row%3A7")
  })

  it("does not ask on while nothing plays or nobody wants to know", async () => {
    const fetch = server(() => reply(200, 0, false))
    const { stop } = heard(online(-5))
    await vi.advanceTimersByTimeAsync(100)
    usePlayerStore.setState({ isPlaying: false })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledTimes(1)
    usePlayerStore.setState({ isPlaying: true })
    await vi.advanceTimersByTimeAsync(100)
    expect(fetch).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("keeps the 12 songs asked for last", async () => {
    const fetch = server(() => reply(200, 1))
    for (let id = 100; id < 112; id++) heard(file(id))
    heard(file(100)) // so 101 is now the oldest
    heard(file(112))
    await vi.advanceTimersByTimeAsync(100)
    fetch.mockClear()
    heard(file(100))
    await vi.advanceTimersByTimeAsync(100)
    expect(fetch).not.toHaveBeenCalled()
    heard(file(101))
    await vi.advanceTimersByTimeAsync(100)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
