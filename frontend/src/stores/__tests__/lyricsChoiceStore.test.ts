import { beforeEach, expect, it, vi } from "vitest"

const { api } = vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  return { api: { put: vi.fn(async () => ({})), post: vi.fn(async () => ({ data: { id: 12 } })) } }
})
vi.mock("@/lib/api", async (original) => ({ ...(await original<object>()), api }))

import { guestOf } from "@/lib/guestSongs"
import { usePlayerStore } from "@/stores/playerStore"
import { chooseLyrics, shiftLyrics } from "../lyricsChoiceStore"

beforeEach(() => vi.clearAllMocks())

it("keeps what is chosen for a song of the library under its own number", async () => {
  await chooseLyrics(3, { hit: 8 })
  expect(api.post).not.toHaveBeenCalled()
  expect(api.put).toHaveBeenCalledExactlyOnceWith("/songs/3/lyrics/choice", { hit: 8 })
})

it("gets a number for a song that plays without being in the library", async () => {
  const guest = guestOf("yt", { id: "abc", title: "Paper Boats", artist: "Mira Vale", duration: 200.4 })
  usePlayerStore.setState({ currentSong: guest })
  await shiftLyrics(guest.id, 4000)
  expect(api.post).toHaveBeenCalledExactlyOnceWith("/addons/yt/known", expect.objectContaining({ external_id: "abc", title: "Paper Boats", duration: 200 }))
  expect(api.put).toHaveBeenCalledExactlyOnceWith("/songs/12/lyrics/shift", { ms: 4000 })
  usePlayerStore.setState({ currentSong: null })
  await expect(shiftLyrics(guest.id, 0)).rejects.toThrow("does not play")
})
