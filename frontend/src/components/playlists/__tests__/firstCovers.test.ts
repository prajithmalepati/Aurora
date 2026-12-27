import { describe, expect, it } from "vitest"
import type { CoverSong } from "@/night/covers"
import { asksForPlays, firstCovers } from "../firstCovers"

const song = (id: number, album: string, art: string | null = `${album}.jpg`) =>
  ({ id, title: `Song ${id}`, artist: "Someone", album, album_artist: "Someone", album_art_path: art, artwork_url: null, source: "local" }) as CoverSong

describe("the picture of a playlist", () => {
  it("shows the first three covers that differ", () => {
    const songs = [song(1, "a"), song(2, "a"), song(3, "none", null), song(4, "b"), song(5, "c"), song(6, "d")]
    expect(firstCovers(songs).map((s) => s.album)).toEqual(["a", "b", "c"])
  })

  it("is empty for a playlist without covers", () => {
    expect(firstCovers([song(1, "a", null)])).toEqual([])
    expect(firstCovers([])).toEqual([])
  })

  it("follows what was heard only where the rule asks for it", () => {
    expect(["played:>=10", "rock AND last_played:never"].map(asksForPlays)).toEqual([true, true])
    expect([undefined, "added:<30d", "genre:jazz"].map(asksForPlays)).toEqual([false, false, false])
  })
})
