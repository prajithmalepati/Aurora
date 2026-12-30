import { describe, expect, it } from "vitest"
import type { Song } from "@/types"
import { listOf, readPlace } from "../playPlace"

const song = { id: 1, album: "Harbor", file_path: "/music/A/Harbor/01.flac" } as Song
const there = { playlist: (id: number) => id === 4, smart: (id: number) => id === 7 }
const all = { kind: "all-songs" }

describe("where the playing song is shown", () => {
  it("is the playlist or smart playlist it plays from", () => {
    expect(listOf(song, null, 4, there)).toEqual({ kind: "playlist", id: 4 })
    // a smart playlist's id is not a playlist's
    expect(listOf(song, { kind: "smart", id: 7 }, 7, there)).toEqual({ kind: "smart", id: 7 })
  })

  it("is nowhere where that list is gone", () => {
    expect(listOf(song, null, 5, there)).toBeNull()
    expect(listOf(song, { kind: "smart", id: 4 }, 4, there)).toBeNull()
  })

  it("is the album or folder it plays from", () => {
    const album = { kind: "album", name: "Harbor", by: "A" } as const
    expect(listOf(song, album, null, there)).toEqual(album)
    for (const path of ["/music/A/Harbor", "/music", "/music/"]) {
      expect(listOf(song, { kind: "folder", path }, null, there)).toEqual({ kind: "folder", path })
    }
  })

  it("is All Songs for a song that is not of that album or folder, and for the library", () => {
    expect(listOf(song, { kind: "album", name: "Other" }, null, there)).toEqual(all)
    expect(listOf(song, { kind: "folder", path: "/music/A/Harb" }, null, there)).toEqual(all)
    expect(listOf(song, null, null, there)).toEqual(all)
  })

  it("takes nothing odd from what was kept", () => {
    expect(readPlace({ kind: "folder", path: "/m" })).toEqual({ kind: "folder", path: "/m" })
    expect(readPlace({ kind: "album", name: "Harbor", by: 3 })).toEqual({ kind: "album", name: "Harbor", by: null })
    for (const bad of [undefined, null, "album", { kind: "smart", id: "7" }, { kind: "folder" }]) expect(readPlace(bad)).toBeNull()
  })
})
