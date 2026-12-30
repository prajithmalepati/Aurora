import { describe, expect, it } from "vitest"
import { broughtIn, foundTheirPlace, heldAs, lineId, linesOf, moveLine, orderOf, rowsWith, waitingAt } from "@/lib/waiting"
import { sortPlaylistSongs } from "@/lib/playlistSort"
import type { PlaylistSong, WaitingSong } from "@/types"

const song = (id: number, position: number, title = `s${id}`) => ({ id, position, title, artist: "A", album: null, duration: 1 }) as PlaylistSong
const row = (id: number, position: number, title = `w${id}`): WaitingSong => ({ id, position, title, artist: "A", album: null, duration: null, maybe: null })
const list = { songs: [song(1, 0), song(2, 2)], waiting: [row(1, 1), row(2, 3)] }
const ids = (lines: Parameters<typeof waitingAt>[0]) => lines.map(lineId)

describe("waiting rows", () => {
  it("stand at their places among the songs", () => {
    expect(ids(linesOf(list))).toEqual([1, -1, 2, -2])
    expect(linesOf({ songs: list.songs })).toBe(list.songs)
  })

  it("are sorted with the songs", () => {
    expect(ids(sortPlaylistSongs(linesOf(list), "title", "asc"))).toEqual([1, 2, -1, -2])
  })

  it("give the table its rows, in which only songs are numbered", () => {
    const lines = linesOf(list)
    expect(rowsWith(2, waitingAt(lines))).toEqual([0, list.waiting[0], 1, list.waiting[1]])
    expect(rowsWith(0, waitingAt(linesOf({ songs: [], waiting: list.waiting })))).toEqual(list.waiting)
  })

  it("keep their place when a song is dragged past them", () => {
    const moved = moveLine(linesOf(list), 2, -1)!
    expect(ids(moved)).toEqual([1, 2, -1, -2])
    expect(orderOf(ids(moved))).toEqual({ songIds: [1, 2], waiting: [[1, 2], [2, 3]] })
    expect(ids(linesOf(heldAs(moved)))).toEqual([1, 2, -1, -2])
    expect(moveLine(linesOf(list), 2, 99)).toBeNull()
  })
})

describe("what is said", () => {
  it("after a list was brought in", () => {
    expect(broughtIn("Trip", 12, 0)).toEqual({ said: "“Trip” is there, with 12 songs", more: null })
    expect(broughtIn("Trip", 0, 4)).toEqual({ said: "“Trip” is there. None of its songs are in your library yet.", more: null })
    expect(broughtIn("Trip", 1, 3, 2)).toEqual({
      said: "“Trip” is there, with 1 song",
      more: "1 song is not in your library yet. Its row is gray, and fills in when the song arrives. Aurora is not sure about 2 songs. Open the playlist to answer.",
    })
    expect(broughtIn("Trip", 5, 3).more).toBe("3 songs are not in your library yet. Their rows are gray, and fill in when the songs arrive.")
  })

  it("when songs arrived", () => {
    expect(foundTheirPlace(1)).toBe("1 song found its place in a playlist")
    expect(foundTheirPlace(3)).toBe("3 songs found their place in your playlists")
  })
})
