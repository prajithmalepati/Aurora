import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/night/appStage", () => ({ stage: { lift: vi.fn() } }))

import { useMenu } from "@/components/menu/store"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { showInList, useReveal } from "@/stores/revealStore"
import { useSongStore } from "@/stores/songStore"

const song = { id: 3, album: "Harbor", file_path: "/m/h/1.flac", source: "local_scan" } as Song
const play = (...rest: unknown[]) =>
  usePlayerStore.getState().playSong(song, [song], ...(rest as [number?, number?, never?]))

describe("Show in list", () => {
  beforeEach(() => {
    useSongStore.setState({ view: { kind: "settings" }, sourceFilter: null, scrollToTop: 0 })
    useMenu.setState({ visit: null })
    useReveal.setState({ reveal: null })
  })

  it("goes to the playlist and says which song", () => {
    usePlaylistStore.setState({ playlists: [{ id: 4 } as never] })
    play(4)
    showInList()
    expect(useSongStore.getState().view).toEqual({ kind: "playlist", playlistId: 4 })
    expect(useReveal.getState().reveal).toMatchObject({ songId: 3 })
  })

  it("opens the album it plays from", () => {
    usePlayerStore.getState().playSong(song, [song], null, undefined, { kind: "album", name: "Harbor", by: "A" })
    showInList()
    expect(useSongStore.getState().view).toEqual({ kind: "albums" })
    expect(useMenu.getState().visit).toEqual({ album: "Harbor", by: "A" })
  })

  it("shows every source in All Songs, also when coming from Recently Added", () => {
    useSongStore.setState({ view: { kind: "all-songs" }, sourceFilter: "offline" })
    // a queue of its own, so that no list is remembered for it
    usePlayerStore.getState().playSong(song, [song, { ...song, id: 9 }])
    useSongStore.getState().setView({ kind: "recently-added" })
    showInList()
    expect(useSongStore.getState()).toMatchObject({ view: { kind: "all-songs" }, sourceFilter: null })
  })

  it("leaves the page that is there where it is", () => {
    useSongStore.setState({ view: { kind: "all-songs" } })
    play()
    showInList()
    expect(useSongStore.getState().scrollToTop).toBe(0)
  })

  it("keeps the place when the queue panel plays the same queue again, not for another", () => {
    const folder = { kind: "folder", path: "/m" } as const
    usePlayerStore.getState().playSong(song, [song], null, undefined, folder)
    play()
    expect(usePlayerStore.getState().queueFrom).toEqual(folder)
    usePlayerStore.getState().playSong(song, [song, { ...song, id: 8 }])
    expect(usePlayerStore.getState().queueFrom).toBeNull()
  })
})
