import { afterEach, beforeEach, expect, it, vi } from "vitest"

// a minimal stand-in for React's hooks: one drawing of one hook
const h = vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  return { state: null as unknown, leave: undefined as void | (() => void) }
})
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  useState: () => [h.state, (next: unknown) => void (h.state = typeof next === "function" ? next(h.state) : next)],
  useEffect: (fn: () => void | (() => void)) => void (h.leave = fn()),
}))
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: () => "" }))
vi.mock("@/stores/settingsStore", () => ({ useSettingsStore: () => true }))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }))

import { api } from "@/lib/api"
import { useSongLyrics } from "../useSongLyrics"

const words = { data: { source: "lrclib", synced: null, plain: "paper boats" } }
const asked = () => vi.mocked(api.get).mock.calls.map(([path]) => path)
const after = (ms: number, answer: () => unknown) => new Promise((done, fail) => setTimeout(() => {
  try {
    done(answer())
  } catch (e) {
    fail(e)
  }
}, ms))

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  h.state = null
})
afterEach(() => {
  if (h.leave) h.leave()
  vi.useRealTimers()
})

it("asks once when the internet answers at once", async () => {
  vi.mocked(api.get).mockImplementation(() => after(100, () => words) as never)
  useSongLyrics(1, true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(asked()).toEqual(["/songs/1/lyrics?online=1"])
  expect(h.state).toMatchObject({ songId: 1, online: true, lyrics: words.data })
})

it("asks the file too when the internet is slow", async () => {
  vi.mocked(api.get).mockImplementation(((path: string) => after(path.includes("online") ? 900 : 10, () => words)) as never)
  useSongLyrics(1, true)
  await vi.advanceTimersByTimeAsync(300)
  expect(asked()).toEqual(["/songs/1/lyrics?online=1", "/songs/1/lyrics"])
  expect(h.state).toMatchObject({ online: false })
  await vi.advanceTimersByTimeAsync(1000)
  expect(h.state).toMatchObject({ online: true })
})

it("asks the file when the request itself failed at once", async () => {
  vi.mocked(api.get).mockImplementation(((path: string) => after(10, () => {
    if (path.includes("online")) throw new Error("no answer")
    return words
  })) as never)
  useSongLyrics(1, true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(asked()).toHaveLength(2)
})
