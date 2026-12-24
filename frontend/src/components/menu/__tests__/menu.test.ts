import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"
import { folderOf } from "../folderOf"
import { headingFor, itemsFor } from "../items"
import { isMenuKey, place, step } from "../keys"
import { LONG_PRESS_MS, menuProps } from "../menuProps"
import { queueTarget, songsTarget } from "../targets"
import { closeMenu, openMenu, useMenu } from "../store"
import type { Music, Target } from "../types"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
})

const music: Music = { load: () => Promise.resolve([] as Song[]) }
const labels = (t: Target) => itemsFor(t).map((g) => g.map((i) => i.label))
const one: Target = { kind: "songs", music, count: 1, album: "A", artist: "B", local: true }

describe("itemsFor", () => {
  it("offers a song everything, in one order", () => {
    expect(labels({ ...one, trim: () => {}, removeFromPlaylist: () => {} })).toEqual([
      ["Play", "Play next", "Add to queue"],
      ["Add to playlist", "Tags"],
      ["Go to album", "Go to artist", "Show folder"],
      ["Edit details", "Trim"],
      ["Remove from this playlist", "Delete from library"],
    ])
  })

  it("leaves out what has nothing behind it", () => {
    expect(labels({ kind: "songs", music, count: 1, album: null, artist: "B", local: false })[2]).toEqual(["Go to artist"])
    expect(labels({ ...one, onAlbumPage: true })[2]).toEqual(["Go to artist", "Show folder"])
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
      ["Play", "Play next", "Add to queue"], ["Add to playlist", "Tags"], ["Go to album", "Go to artist"], ["Edit details"],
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

  it("knows a server's song in a selection", () => {
    const of = (source: string) => ({ id: 1, file_path: null, source }) as unknown as Song
    expect(songsTarget([of("local_scan"), of("server:2")])).toMatchObject({ server: true })
    expect(songsTarget([of("local_scan"), of("addon:x")])).toMatchObject({ server: false })
    expect(queueTarget(of("server:2"), 0, false)).toMatchObject({ server: true })
  })

  it("takes a waiting song from the queue, and not the one playing", () => {
    const queued: Target = { kind: "queue", music, index: 2, current: false }
    expect(labels(queued).at(-1)).toEqual(["Remove from the queue", "Delete from library"])
    expect(labels(queued)[0]).toEqual(["Play", "Play next"])
    expect(labels({ ...queued, current: true }).flat()).not.toContain("Remove from the queue")
  })

  it("offers collections their own entries", () => {
    expect(labels({ kind: "playlist", music, id: 1, name: "p", count: 0 })).toEqual([["Edit details"], ["Delete"]])
    expect(labels({ kind: "tag", music, name: "t" })).toEqual([["Play", "Play next", "Add to queue"], ["Add to playlist"], ["Delete"]])
    expect(labels({ kind: "folder", music, path: "/m" }).at(-1)).toEqual(["Show folder"])
    const sp = { id: 1, name: "s", query: "x" } as Extract<Target, { kind: "smart" }>["sp"]
    expect(labels({ kind: "smart", music, sp }).slice(2)).toEqual([["Edit in Mix", "Rename"], ["Delete"]])
    expect(labels({ kind: "album", music, name: "A", album: "A", artist: "B" }).flat()).not.toContain("Delete")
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
