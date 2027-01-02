import { describe, expect, it } from "vitest"
import type { Song } from "@/types"
import { findSongs } from "../finder"

const song = (id: number, title: string, artist: string, tags: string[] = []) => ({ id, title, artist, album: null, tags }) as unknown as Song

const songs = [
  song(1, "Don't Stop Me Now", "Queen"),
  song(2, "Back in Black", "AC/DC", ["Late night"]),
  song(3, "Halo", "Beyoncé"),
  song(4, "The Lantern", "Ash"),
  song(5, "మహానటి", "Anurag Kulkarni"),
]
const found = (typed: string) => findSongs(songs, typed).map((s) => s.id)

describe("findSongs", () => {
  it.each([
    ["queen dont stop", [1]],
    ["don’t", [1]],
    ["acdc", [2]],
    ["ac/dc black", [2]],
    ["late night", [2]],
    ["beyonce", [3]],
    ["మహా", [5]],
    // where "The" ends and "Lantern" begins
    ["ela", []],
    ["halo queen", []],
  ])("finds %s", (typed, ids) => expect(found(typed)).toEqual(ids))

  it("is the same list when nothing was typed", () => expect(findSongs(songs, "  ")).toBe(songs))
})
