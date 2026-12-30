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

import { buildPlaylistQueue } from "@/lib/playlistQueue"
import { useAddonStore } from "@/stores/addonStore"
import { usePlayed } from "@/stores/playedStore"
import type { Addon, PlaylistSong, WaitingSong } from "@/types"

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
    expect(buildPlaylistQueue(songs).map((s) => s.source)).toEqual(sources)
  })

  it("leaves out a song that is gone, wherever it came from", () => {
    const songs = ["local", "server:1"].flatMap((source, i) =>
      [false, true].map((missing) => makePlaylistSong({ id: i * 2 + Number(missing), title: source, source, missing })))
    expect(buildPlaylistQueue(songs).map((s) => s.id)).toEqual([0, 2])
  })

  it("returns songs in display order (sorted by title ascending)", () => {
    const sortedSongs: PlaylistSong[] = [
      makePlaylistSong({ id: 3, title: "Alpha" }),
      makePlaylistSong({ id: 1, title: "Beta" }),
      makePlaylistSong({ id: 2, title: "Charlie" }),
    ]
    const queue = buildPlaylistQueue(sortedSongs)
    expect(queue.map((s) => s.id)).toEqual([3, 1, 2])
    expect(queue.map((s) => s.title)).toEqual(["Alpha", "Beta", "Charlie"])
  })

  it("filters out non-playable songs (no file_path)", () => {
    const sortedSongs: PlaylistSong[] = [
      makePlaylistSong({ id: 1, title: "Playable" }),
      makePlaylistSong({ id: 2, title: "Unplayable", file_path: null }),
      makePlaylistSong({ id: 3, title: "Also Playable" }),
    ]
    const queue = buildPlaylistQueue(sortedSongs)
    expect(queue.length).toBe(2)
    expect(queue.map((s) => s.id)).toEqual([1, 3])
  })
})

describe("songs a playlist brought in", () => {
  const YT = "aurora.youtube"
  const online = (id: number, more: Partial<PlaylistSong> = {}) => makePlaylistSong({ id, title: `Online ${id}`, file_path: null, source: `addon:${YT}`, ...more })
  const titles = (lines: Parameters<typeof buildPlaylistQueue>[0]) => buildPlaylistQueue(lines).map((s) => s.title)
  const youTube = (enabled: boolean, ready = true) => useAddonStore.setState({ addons: [{ id: YT, built_in: true, enabled, ready } as Addon] })

  it("play from YouTube at their place, while it is on and unless it has nothing for them", () => {
    const lines = [online(1), makePlaylistSong({ id: 2, title: "Here" }), online(3, { missing: true })]
    youTube(true)
    expect(titles(lines)).toEqual(["Online 1", "Here"])
    youTube(false)
    expect(titles(lines)).toEqual(["Here"])
  })

  it("without yt-dlp only those play that were kept", () => {
    const lines = [online(1), online(2)]
    usePlayed.setState({ here: new Set([2]) })
    youTube(true, false)
    expect(titles(lines)).toEqual(["Online 2"])
    youTube(false, false)
    expect(titles(lines)).toEqual([])
  })

  it("a line that is no song yet is passed over", () => {
    const waiting: WaitingSong = { id: 7, position: 0, title: "Gone", artist: "Mira Vale", album: null, duration: 200, maybe: null }
    expect(titles([waiting, makePlaylistSong({ id: 2, title: "Here" })])).toEqual(["Here"])
  })
})
