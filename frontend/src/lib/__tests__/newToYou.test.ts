import { beforeEach, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const lookBack = vi.fn()
const similarTo = vi.fn()
vi.mock("@/lib/lookingBack", () => ({ lookBack }))
vi.mock("@/stores/youtubeStore", () => ({ similarTo }))
const { ApiError } = await import("../api")
const { newToYou } = await import("../newToYou")

const played = (...titles: string[]) => ({ top_songs: titles.map((title, id) => ({ song: { id: id + 1, title, artist: `Artist of ${title}` } as Song })) })
const ask = async () => {
  const told: string[] = []
  return { end: await newToYou("youtube", ({ like }) => told.push(like.title), 1_000_000), told }
}

beforeEach(() => {
  lookBack.mockReset()
  similarTo.mockReset()
})

it("asks nobody before something was played", async () => {
  lookBack.mockResolvedValue(played())
  expect(await ask()).toEqual({ end: "unplayed", told: [] })
  expect(similarTo).not.toHaveBeenCalled()
})

it("takes a song that is not there for an answer, and silence for a fault", async () => {
  lookBack.mockResolvedValue(played("One", "Two"))
  similarTo.mockRejectedValue(new ApiError("Not found there", 404))
  expect(await ask()).toEqual({ end: 0, told: [] })
  similarTo.mockRejectedValue(new ApiError("Too many questions", 429))
  await expect(ask()).rejects.toThrow()
})
