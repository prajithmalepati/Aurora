import { describe, it, expect } from "vitest"
import { songToMediaMetadata } from "@/lib/mediaSession"

const url = (p: string) => `http://x/api/album-art/${p}?token=t`

describe("songToMediaMetadata", () => {
  it("maps title, artist, album and the tokenised art url", () => {
    expect(
      songToMediaMetadata({ title: "T", artist: "A", album: "B", album_art_path: "a.jpg" }, url),
    ).toEqual({ title: "T", artist: "A", album: "B", artwork: [{ src: url("a.jpg") }] })
  })
  it("falls back to artwork_url, then to no artwork; nulls become empty", () => {
    expect(songToMediaMetadata({ title: "T", artwork_url: "http://c/z.png" }, url)).toEqual({
      title: "T", artist: "", album: "", artwork: [{ src: "http://c/z.png" }],
    })
    expect(songToMediaMetadata({ title: "T", artist: null, album: null }, url).artwork).toEqual([])
  })
})
