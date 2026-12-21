import { describe, it, expect } from "vitest"
import { songToMediaMetadata } from "@/lib/mediaSession"

describe("songToMediaMetadata", () => {
  it("maps title, artist, album and the given artwork src", () => {
    expect(songToMediaMetadata({ title: "T", artist: "A", album: "B" }, "blob:x")).toEqual({
      title: "T", artist: "A", album: "B", artwork: [{ src: "blob:x" }],
    })
  })
  it("never takes artwork from the song itself; nulls become empty", () => {
    const song = { title: "T", artist: null, album: null, artwork_url: "http://c/z.png" }
    expect(songToMediaMetadata(song)).toEqual({ title: "T", artist: "", album: "", artwork: [] })
  })
})
