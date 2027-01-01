import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"
import { folderOf } from "@/lib/folderOf"
import { headingFor, headOf, itemsFor } from "../items"
import { onTheWay } from "../hover"
import { isMenuKey, place, step } from "../keys"
import { albumTarget, queueTarget, songsTarget } from "../targets"
import { usePlayerStore } from "@/stores/playerStore"
import { wording } from "../wording"
import { LONG_PRESS_MS, menuProps } from "../menuProps"
import { closeMenu, openMenu, useMenu } from "@/stores/menuStore"
import type { Music, Target } from "@/lib/menuTarget"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

const music: Music = { load: () => Promise.resolve([] as Song[]) }
const labels = (t: Target) => itemsFor(t).map((g) => g.map((i) => i.label))
const one: Target = { kind: "songs", music, count: 1, album: "A", artist: "B", local: true }

describe("the way into the list beside the menu", () => {
  const from = { x: 200, y: 300 }
  const right = { left: 284, right: 572, top: 290, bottom: 600 }

  it("is what lies between the entry and its list", () => {
    expect(onTheWay(from, { x: 230, y: 330 }, right)).toBe(true)
    expect(onTheWay(from, { x: 280, y: 590 }, right)).toBe(true)
    // straight down, back, and up
    expect(onTheWay(from, { x: 202, y: 340 }, right)).toBe(false)
    expect(onTheWay(from, { x: 150, y: 310 }, right)).toBe(false)
    expect(onTheWay(from, { x: 240, y: 260 }, right)).toBe(false)
  })

  it("is the same to the left, where the right has no room", () => {
    const left = { left: -284, right: 4, top: 290, bottom: 600 }
    expect(onTheWay(from, { x: 100, y: 400 }, left)).toBe(true)
    expect(onTheWay(from, { x: 220, y: 320 }, left)).toBe(false)
  })
})

describe("itemsFor", () => {
  it("offers a song everything, in one order", () => {
    expect(labels({ ...one, trim: () => {}, removeFromPlaylist: () => {} })).toEqual([
      ["Play", "Play next", "Add to queue"],
      ["Add to playlist", "Tags"],
      ["Go to album", "Go to artist", "Show folder", "Edit details", "Trim", "Remove from this playlist"],
      ["Delete from library"],
    ])
  })

  it("leaves out what has nothing behind it", () => {
    expect(labels({ kind: "songs", music, count: 1, album: null, artist: "B", local: false })[2]).toEqual(["Go to artist", "Edit details"])
    expect(labels({ ...one, onAlbumPage: true })[2]).toEqual(["Go to artist", "Show folder", "Edit details"])
  })

  it("works on several songs and says how many", () => {
    const several: Target = { ...one, count: 3, trim: () => {} }
    expect(labels(several)).toEqual([
      ["Play", "Play next", "Add to queue"], ["Add to playlist", "Tags"], ["Edit details"], ["Delete from library"],
    ])
    expect(headingFor(several)).toBe("3 songs")
    expect(headingFor(one)).toBeNull()
  })

  it("lets the words of a server's song be edited, and nothing about its file", () => {
    expect(labels({ ...one, local: false, server: true })).toEqual([
      ["Play", "Play next", "Add to queue"], ["Add to playlist", "Tags"], ["Go to album", "Go to artist", "Edit details"],
    ])
    expect(labels({ kind: "queue", music, index: 0, current: true, server: true }).flat()).not.toContain("Delete from library")
    expect(labels({ kind: "queue", music, index: 0, current: true, server: true }).flat()).toContain("Edit details")
  })

  it("offers no Trim where Aurora has no file", () => {
    const of = (source: string) => ({ id: 1, title: "t", file_path: null, source }) as unknown as Song
    for (const source of ["server:2", "addon:x"]) {
      // as a playlist's table makes it
      expect(labels(songsTarget([of(source)], { trim: () => {} })).flat()).not.toContain("Trim")
    }
    const file = { id: 1, title: "t", file_path: "/m/a.flac", source: "local_scan" } as unknown as Song
    expect(labels(songsTarget([file], { trim: () => {} })).flat()).toContain("Trim")
  })

  it("offers a song that is not in the library to be played and added", () => {
    const guest = { id: -5, title: "t", artist: "a", album: "b", file_path: null, source: "addon:x" } as unknown as Song
    expect(labels(songsTarget([guest]))).toEqual([["Play", "Play next", "Add to queue"], ["Add to library"]])
    expect(labels(queueTarget(guest, 0, true))).toEqual([["Play"], ["Add to library"]])
  })

  it("lets another one be chosen for a song of the library that plays from YouTube", () => {
    const online = { id: 5, title: "t", artist: "a", file_path: null, source: "addon:aurora.youtube" } as unknown as Song
    expect(labels(songsTarget([online])).flat()).toEqual(expect.arrayContaining(["Tags", "Edit details", "Choose on YouTube…"]))
    expect(labels(songsTarget([online, online])).flat()).not.toContain("Choose on YouTube…")
  })

  it("knows a server's song in a selection", () => {
    const of = (source: string) => ({ id: 1, file_path: null, source }) as unknown as Song
    expect(songsTarget([of("local_scan"), of("server:2")])).toMatchObject({ server: true })
    expect(songsTarget([of("local_scan"), of("addon:x")])).toMatchObject({ server: false })
    expect(queueTarget(of("server:2"), 0, false)).toMatchObject({ server: true })
  })

  it("takes a waiting song from the queue, and not the one playing", () => {
    const queued: Target = { kind: "queue", music, index: 2, current: false }
    // a line between taking it off the list and taking it out of the library
    expect(labels(queued).slice(-2)).toEqual([["Remove from the queue"], ["Delete from library"]])
    expect(labels(queued)[0]).toEqual(["Play", "Play next"])
    expect(labels({ ...queued, current: true }).flat()).not.toContain("Remove from the queue")
  })

  it("offers to show the playing song in its list, and no other", () => {
    expect(labels({ kind: "queue", music, index: 0, current: true, show: true })).toContainEqual(["Show in list", "Edit details"])
    const song = { id: 1, source: "local" } as Song
    usePlayerStore.setState({ currentSong: song, queue: [song, song], queueIndex: 0, queuePlaylistId: null, queueFrom: null })
    expect(queueTarget(song, 0, true)).toMatchObject({ show: true })
    expect(queueTarget(song, 1, false)).toMatchObject({ show: false })
    // the playlist it plays from is gone
    usePlayerStore.setState({ queuePlaylistId: 99 })
    expect(queueTarget(song, 0, true)).toMatchObject({ show: false })
    usePlayerStore.setState({ currentSong: null, queue: [], queuePlaylistId: null })
  })

  it("moves a waiting song up and down, where it has somewhere to go", () => {
    const queued: Target = { kind: "queue", music, index: 2, current: false, up: true, down: true }
    expect(labels(queued)).toContainEqual(["Move up", "Move down", "Remove from the queue"])
    expect(labels({ ...queued, up: false, down: false }).flat()).not.toContain("Move up")
    usePlayerStore.setState({ queue: [1, 2, 3, 4].map((id) => ({ id }) as Song), queueIndex: 0 })
    const at = (i: number) => queueTarget({ id: i + 1, source: "local" } as Song, i, i === 0)
    // the first that waits cannot go above the song that plays, the last not below the end
    expect(at(1)).toMatchObject({ up: false, down: true })
    expect(at(3)).toMatchObject({ up: true, down: false })
    expect(at(0)).toMatchObject({ up: false, down: false })
  })

  it("offers collections their own entries", () => {
    expect(labels({ kind: "playlist", music, id: 1, name: "p", count: 0 })).toEqual([["Edit details"], ["Delete"]])
    expect(labels({ kind: "playlist", music, id: 1, name: "p", count: 0, missing: 2 })).toEqual([["Edit details", "Save missing songs as a list"], ["Delete"]])
    expect(labels({ kind: "tag", music, name: "t" })).toEqual([["Play", "Play next", "Add to queue"], ["Add to playlist"], ["Delete"]])
    expect(labels({ kind: "folder", music, path: "/m" })).toEqual([
      ["Play", "Play next", "Add to queue"], ["Add to playlist", "Tags"], ["Show folder", "Make playlists"],
    ])
    const sp = { id: 1, name: "s", query: "x" } as Extract<Target, { kind: "smart" }>["sp"]
    expect(labels({ kind: "smart", music, sp }).slice(2)).toEqual([["Edit in Mix", "Rename"], ["Delete"]])
    expect(labels({ kind: "album", music, name: "A", album: "A", artist: "B" }).flat()).not.toContain("Delete")
  })

  it("says at its top what it is about", () => {
    const song = { id: 1, title: "Undertow", artist: "Warpaint" } as Song
    const head = (t: Target, first?: Song) => headOf(t as Parameters<typeof headOf>[0], first)
    expect(head(one, song)).toEqual({ name: "Undertow", line: "Warpaint" })
    // before a cover's song is known
    expect(head(one)).toEqual({ name: "A", line: "B" })
    expect(head({ ...one, count: 3 }, song)).toEqual({ name: "3 songs" })
    expect(head({ kind: "folder", music, path: "D:\\Music\\Rock\\" })).toEqual({ name: "Rock", line: "Folder" })
    expect(head({ kind: "playlist", music, id: 1, name: "p", count: 1 })).toEqual({ name: "p", line: "1 song" })
  })

  it("offers Reset on a changed setting only", () => {
    expect(labels({ kind: "setting", changed: true, reset: () => {} })).toEqual([["Reset"]])
    expect(itemsFor({ kind: "setting", changed: false, reset: () => {} })).toEqual([])
  })
})

describe("keys", () => {
  it("knows the two menu keys", () => {
    expect(isMenuKey({ key: "ContextMenu", shiftKey: false })).toBe(true)
    expect(isMenuKey({ key: "F10", shiftKey: true })).toBe(true)
    expect(isMenuKey({ key: "F10", shiftKey: false })).toBe(false)
  })

  it("moves by arrows, Home, End and letters", () => {
    const l = ["Play", "Play next", "Add to queue", "Tags"]
    expect(step("ArrowDown", -1, l)).toBe(0)
    expect(step("ArrowDown", 3, l)).toBe(0)
    expect(step("ArrowUp", 0, l)).toBe(3)
    expect(step("ArrowUp", -1, l)).toBe(3)
    expect(step("End", 0, l)).toBe(3)
    expect(step("p", 0, l)).toBe(1)
    expect(step("p", 1, l)).toBe(0)
    expect(step("t", -1, l)).toBe(3)
    expect(step("z", 0, l)).toBeNull()
    expect(step(" ", 0, l)).toBeNull()
  })

  it("stays inside the window and grows from the point", () => {
    const view = { width: 1280, height: 720 }
    const size = { width: 240, height: 300 }
    expect(place(100, 100, size, view)).toEqual({ left: 100, top: 100, originX: 0, originY: 0 })
    expect(place(1270, 710, size, view)).toEqual({ left: 1030, top: 410, originX: 240, originY: 300 })
    const tall = place(600, 200, { width: 240, height: 700 }, view)
    expect(tall.top).toBe(12)
  })

  it("names a file's folder as the tree does", () => {
    expect(folderOf("/m/a/b.flac")).toBe("/m/a")
    expect(folderOf("\\\\?\\C:\\m\\b.flac")).toBe("/C:/m")
  })
})

const element = (tagName = "DIV") =>
  ({
    tagName,
    getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 40, width: 100 }),
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    focus: vi.fn(),
  }) as unknown as Element & { setAttribute: ReturnType<typeof vi.fn>; removeAttribute: ReturnType<typeof vi.fn> }

const event = (on: Element, more: object) =>
  ({ target: on, currentTarget: on, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...more }) as never

beforeEach(() => useMenu.setState({ menu: null }))
afterEach(() => vi.useRealTimers())

describe("store", () => {
  it("opens at a point or under an element, marks it, and closes", () => {
    openMenu({ x: 5, y: 6 }, one)
    expect(useMenu.getState().menu).toMatchObject({ x: 5, y: 6, keyboard: false })
    const row = element()
    openMenu(row, one, { keyboard: true })
    expect(useMenu.getState().menu).toMatchObject({ x: 34, y: 42, keyboard: true })
    expect(row.setAttribute).toHaveBeenCalledWith("data-menu-open", "")
    closeMenu()
    expect(row.removeAttribute).toHaveBeenCalledWith("data-menu-open")
    expect(useMenu.getState().menu).toBeNull()
  })
})

describe("opening", () => {
  it("opens on Shift+F10 and keeps the key from the page", () => {
    const row = element()
    const e = event(row, { key: "F10", shiftKey: true })
    menuProps(() => one).onKeyDown(e)
    expect(useMenu.getState().menu?.keyboard).toBe(true)
    expect((e as { preventDefault: () => void }).preventDefault).toHaveBeenCalled()
  })

  it("leaves fields and things without entries to the system", () => {
    const e = event(element("INPUT"), { clientX: 1, clientY: 1 })
    menuProps(() => one).onContextMenu(e)
    menuProps(() => ({ kind: "setting", changed: false, reset: () => {} })).onContextMenu(event(element(), { clientX: 1, clientY: 1 }))
    expect(useMenu.getState().menu).toBeNull()
    expect((e as { preventDefault: () => void }).preventDefault).not.toHaveBeenCalled()
  })

  it("opens after a long press, unless the finger moves", () => {
    vi.useFakeTimers()
    const props = menuProps(() => one)
    const down = event(element(), { pointerType: "touch", clientX: 50, clientY: 50 })
    props.onPointerDown(down)
    props.onPointerMove(event(element(), { clientX: 90, clientY: 50 }))
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(useMenu.getState().menu).toBeNull()
    props.onPointerDown(down)
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(useMenu.getState().menu).toMatchObject({ x: 50, y: 50 })
  })
})

describe("the question before deleting", () => {
  const ask = (...songs: Partial<Song>[]) => wording({ kind: "delete-songs", songs: songs as Song[] }).text
  const file = { file_path: "/m/a.flac", source: "local" }

  it("says that a song whose file stays comes back, and not that it is gone for good", () => {
    expect(ask(file)).toBe(
      "The song leaves your library, playlists and tags. Its file stays on disk, so the next look at its folder brings it back as a new song.",
    )
    expect(ask(file, file)).toBe(
      "The songs leave your library, playlists and tags. Files stay on disk, so the next look at their folders brings them back as new songs.",
    )
  })

  it("does not say so of a song without a file", () => {
    expect(ask({ file_path: null, source: "addon:x" })).toBe(
      "The song leaves your library, playlists and tags. Files on disk are not touched. This cannot be undone.",
    )
  })
})

describe("an album from the menu", () => {
  it("is asked for by its name and its artist", async () => {
    const asked: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url)
      return { ok: true, json: async () => ({ data: { songs: [] } }) }
    })
    const target = albumTarget({ name: "Symphony No. 5", artist: "Various Artists" })
    if (target.kind === "album") await target.music.load()
    expect(asked[0]).toContain("/albums/Symphony%20No.%205?artist=Various%20Artists")
  })

  it("is known to a song by its album artist, else its artist", () => {
    const song = { album: "Comp", artist: "A1", album_artist: "Various", source: "local", file_path: "/a" } as Song
    expect(songsTarget([song])).toMatchObject({ albumBy: "Various" })
    expect(songsTarget([{ ...song, album_artist: "" }])).toMatchObject({ albumBy: "A1" })
  })
})
