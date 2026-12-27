/* Changes that keep coming do not have the whole index read each time. */
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { loadIndex, type LibraryIndex } from "../index"
import { libraryChanged } from "../stale"
import { useMix } from "../store"

vi.mock("../index", () => ({ loadIndex: vi.fn() }))
vi.mock("../model", () => ({ emptyState: () => ({}), prune: (state: object) => state, rowOf: () => -1 }))
vi.mock("@/night/appStage", () => ({ stage: { renamed: () => {} } }))

beforeEach(() => void vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] }))
afterEach(() => void vi.useRealTimers())

it("reads at once after a change, then rests eight times as long as that took", async () => {
  vi.stubGlobal("window", globalThis)
  vi.mocked(loadIndex).mockImplementation(async () => {
    await new Promise((done) => setTimeout(done, 100))
    return {} as LibraryIndex
  })
  const change = () => {
    libraryChanged()
    void useMix.getState().load()
  }
  change()
  await vi.advanceTimersByTimeAsync(100)
  expect(loadIndex).toHaveBeenCalledTimes(1)
  // ten changes in the 800 ms of rest: one reading, at their end, that has them all
  for (let i = 0; i < 10; i++) {
    change()
    await vi.advanceTimersByTimeAsync(70)
  }
  expect(loadIndex).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(200)
  expect(loadIndex).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(5000)
  expect(loadIndex).toHaveBeenCalledTimes(2)
  change()
  expect(loadIndex).toHaveBeenCalledTimes(3)
})
