/**
 * Playlist sorted queue regression tests.
 *
 * Verifies that the playback queue matches the displayed sort order —
 * not the raw playlist order — when a user sorts a playlist by any column
 * (title, artist, album, type/file_format, duration).
 *
 * Bug report: after sorting a playlist by Type, clicking the first visible
 * song starts it, but Next follows the playlist's default/manual order.
 */
import { describe, it, expect, vi } from "vitest"

import { buildPlaylistQueue, coversOf } from "@/lib/playlistQueue"
import { learn } from "@/stores/outsideStore"
import type { PlaylistSong, Song, WaitingSong } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

function makePlaylistSong(overrides: Partial<PlaylistSong> & { id: number; title: string }): PlaylistSong {
  return {
    artist: "Test Artist",
    album: null,
    duration: 180,
    file_path: `/music/${overrides.title.toLowerCase().replace(/\s+/g, "_")}.mp3`,
    file_format: "mp3",
    source: "local",
    tags: [],
    position: overrides.id,
    ...overrides,
  }
}

describe("buildPlaylistQueue", () => {
  it("leaves every song where it comes from, so that its sound and cover are asked for there", () => {
    const sources = ["local", "server:1", "addon:radio"]
    const songs = sources.map((source, i) => makePlaylistSong({ id: i + 1, title: source, source, file_path: i ? null : "/music/a.mp3" }))
    expect(buildPlaylistQueue(songs, null).map((s) => s.source)).toEqual(sources)
  })

  it("leaves out a song that is gone, wherever it came from", () => {
    const songs = ["local", "server:1"].flatMap((source, i) =>
      [false, true].map((missing) => makePlaylistSong({ id: i * 2 + Number(missing), title: source, source, missing })))
    expect(buildPlaylistQueue(songs, null).map((s) => s.id)).toEqual([0, 2])
  })

  it("returns songs in display order (sorted by title ascending)", () => {
    const sortedSongs: PlaylistSong[] = [
      makePlaylistSong({ id: 3, title: "Alpha" }),
      makePlaylistSong({ id: 1, title: "Beta" }),
      makePlaylistSong({ id: 2, title: "Charlie" }),
    ]
    const queue = buildPlaylistQueue(sortedSongs, null)
    expect(queue.map((s) => s.id)).toEqual([3, 1, 2])
    expect(queue.map((s) => s.title)).toEqual(["Alpha", "Beta", "Charlie"])
  })

  it("filters out non-playable songs (no file_path)", () => {
    const sortedSongs: PlaylistSong[] = [
      makePlaylistSong({ id: 1, title: "Playable" }),
      makePlaylistSong({ id: 2, title: "Unplayable", file_path: null }),
      makePlaylistSong({ id: 3, title: "Also Playable" }),
    ]
    const queue = buildPlaylistQueue(sortedSongs, null)
    expect(queue.length).toBe(2)
    expect(queue.map((s) => s.id)).toEqual([1, 3])
  })
})

describe("gray rows", () => {
  const row = (id: number, more: Partial<WaitingSong> = {}): WaitingSong =>
    ({ id, position: id, title: `Gone ${id}`, artist: "Mira Vale", album: null, duration: 200, maybe: null, ...more })
  const titles = (rows: WaitingSong[], youTube: string | null = "aurora.youtube") => {
    const songs = [makePlaylistSong({ id: 1, title: "Here" })]
    return buildPlaylistQueue([...songs, ...rows], youTube).map((s) => s.title)
  }

  it("play from YouTube at their place while it is on, under the row's own words", () => {
    const [, gone] = buildPlaylistQueue([makePlaylistSong({ id: 1, title: "Here" }), row(7)], "aurora.youtube")
    expect(gone).toMatchObject({ title: "Gone 7", artist: "Mira Vale", duration: 200, source: "addon:aurora.youtube", external_id: "row:7" })
    expect(gone.id).toBeLessThan(0)
    expect(titles([row(7)], null)).toEqual(["Here"])
  })

  it("do not while there is a question to answer, or no artist to look for", () => {
    const maybe = { id: 3, title: "Gone 8", artist: "Mira Vale", album: null, duration: 200 }
    expect(titles([row(8, { maybe }), row(9, { artist: "" }), row(10, { artist: "", title: "Mira Vale - Boats" })])).toEqual(["Here", "Mira Vale - Boats"])
  })

  it("are left out when YouTube was asked for them before the window was opened, until it has them", () => {
    const [found] = buildPlaylistQueue([row(14)], "aurora.youtube")
    const rows = [row(13, { not_found_at: "x" }), row(14, { not_found_at: "x" })]
    expect(titles(rows)).toEqual(["Here"])
    learn([[found.id, { cover: null }]])
    expect(titles(rows)).toEqual(["Here", "Gone 14"])
  })

  it("play the very song the listener chose", () => {
    const outside = { id: "aaaaaaaaaa1", cover: "https://c.example/1.jpg", chosen: true }
    const [song] = buildPlaylistQueue([row(15, { outside, artist: "" })], "aurora.youtube")
    expect(song).toMatchObject({ title: "Gone 15", external_id: "aaaaaaaaaa1", artwork_url: outside.cover })
    expect(buildPlaylistQueue([row(15, { outside: { ...outside, chosen: undefined } })], "aurora.youtube")[0].external_id).toBe("row:15")
  })

  it("are left out once YouTube does not have them, and get the cover of what it has", () => {
    const [eleven, twelve] = buildPlaylistQueue([row(11), row(12)], "aurora.youtube") as [Song, Song]
    learn([[eleven.id, null], [twelve.id, { cover: "https://c.example/12.jpg" }]])
    const queue = buildPlaylistQueue([row(11), row(12)], "aurora.youtube")
    expect(queue.map((s) => [s.title, s.artwork_url])).toEqual([["Gone 12", "https://c.example/12.jpg"]])
  })

  it("have a cover above the list once it is known, each line turned to its own", () => {
    const [found] = buildPlaylistQueue([row(17)], "aurora.youtube")
    const lines = [row(16), row(17), makePlaylistSong({ id: 1, title: "Here" }), row(18, { outside: { id: "x", cover: "https://c.example/18.jpg" } })]
    learn([[found.id, { cover: "https://c.example/17.jpg" }]])
    const { songs, at } = coversOf(lines, "aurora.youtube")
    expect(songs.map((s) => s.title)).toEqual(["Gone 17", "Here", "Gone 18"])
    expect([...at]).toEqual([[-17, 0], [1, 1], [-18, 2]])
    expect(coversOf(lines, null).songs.map((s) => s.title)).toEqual(["Here"])
  })
})
