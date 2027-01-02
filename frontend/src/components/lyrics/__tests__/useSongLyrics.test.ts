import { afterEach, beforeEach, expect, it, vi } from "vitest"

// a minimal stand-in for React's hooks: one drawing of one hook
const h = vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  return { state: null as unknown, leave: undefined as void | (() => void), song: null as unknown, anyway: null as number | null }
})
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  useState: () => [h.state, (next: unknown) => void (h.state = typeof next === "function" ? next(h.state) : next)],
  useEffect: (fn: () => void | (() => void)) => void (h.leave = fn()),
}))
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: (pick: (state: unknown) => unknown) => pick({ currentSong: h.song }) }))
vi.mock("@/stores/settingsStore", () => ({ useSettingsStore: () => true }))
vi.mock("@/stores/lyricsChoiceStore", () => ({ useLyricsChoices: (pick: (state: unknown) => unknown) => pick({ revision: 0, anyway: h.anyway }) }))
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
  h.song = null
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

it("asks about a song that is not in the library with its names", async () => {
  vi.mocked(api.get).mockImplementation(() => after(100, () => words) as never)
  h.song = { id: -7, source: "addon:yt", external_id: "row:4", title: "Paper Boats & more", artist: "Mira Vale", album: "Harbor", duration: 200 }
  useSongLyrics(-7, true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(asked()).toEqual(["/lyrics/outside?title=Paper+Boats+%26+more&artist=Mira+Vale&album=Harbor&duration=200&source=addon%3Ayt&external_id=row%3A4&online=1"])
  expect(h.state).toMatchObject({ songId: -7, lyrics: words.data })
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

it("holds back words in another language until the listener wants them", () => {
  const lyrics = { source: "lrclib_other", synced: null, plain: "kaagaz ki naav", language: "Hindi" }
  h.state = { songId: 1, online: true, lyrics }
  expect(useSongLyrics(1, false)).toMatchObject({ lyrics: { plain: null }, heldBack: { language: "Hindi" } })
  h.anyway = 1
  expect(useSongLyrics(1, false)).toMatchObject({ lyrics, heldBack: null })
  h.anyway = null
})
