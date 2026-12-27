import type { PointerEvent as Press } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { addToPlaylist } from "@/components/menu/actions"
import { songsTarget } from "@/components/menu/targets"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { Playlist, Song } from "@/types"
import { edgePull, pressSongs, useSongDrag } from "../songDrag"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
vi.mock("@/components/menu/actions", () => ({ addToPlaylist: vi.fn(() => Promise.resolve()) }))

const song = (id: number) => ({ id, title: `Song ${id}`, tags: [] }) as unknown as Song
const walk = { id: 7, name: "Evening walk" } as Playlist

/** what lies under the pointer: a playlist, the list of the side bar round it, or neither */
let under: { playlist?: string; list?: { scrollTop: number; getBoundingClientRect: () => { top: number; bottom: number } } } | null
const element = () => under && {
  closest: (selector: string) => selector === "[data-playlist]" ? under?.playlist && { dataset: { playlist: under.playlist } } : under?.list ?? null,
}
let frames: ((now: number) => void)[]
let still = false

const row = { closest: () => null }
const target = vi.fn(() => songsTarget([song(1)]))
const press = (over = {}) =>
  pressSongs({ button: 0, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 100, clientY: 100, target: row, ...over } as unknown as Press, target)
/** what the browser would send to the window; returns whether it went on to the page */
const send = (type: string, fields = {}) => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, buttons: 1, clientX: 100, clientY: 100, ...fields })
  window.dispatchEvent(event)
  return !event.defaultPrevented
}
const held = () => useSongDrag.getState().held
const over = () => useSongDrag.getState().over

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  under = null
  frames = []
  still = false
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: still }) }))
  vi.stubGlobal("document", { elementFromPoint: element, body: { setPointerCapture: vi.fn() } })
  vi.stubGlobal("requestAnimationFrame", (run: (now: number) => void) => frames.push(run))
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []))
  useSongDrag.setState({ held: null, leaving: false, over: null })
  usePlaylistStore.setState({ playlists: [walk] })
})
afterEach(() => {
  send("pointercancel")
  vi.useRealTimers()
})

describe("a press on a song", () => {
  it("that moves by less than 6 px is a click", () => {
    press()
    send("pointermove", { clientX: 105 })
    send("pointerup", { clientX: 105 })
    expect(send("click")).toBe(true)
    expect(held()).toBeNull()
    expect(target).not.toHaveBeenCalled()
  })

  it("takes the song along from 6 px on, and is no click then", () => {
    press()
    send("pointermove", { clientX: 106 })
    expect(held()).toEqual({ text: "Song 1", x: 106, y: 100 })
    send("pointerup")
    expect(send("click")).toBe(false)
    expect(send("click")).toBe(true)
    expect(addToPlaylist).not.toHaveBeenCalled()
  })

  it("does not start with another button, a second pointer or a finger, but does with a pen", () => {
    for (const no of [{ button: 2 }, { isPrimary: false }, { pointerType: "touch" }]) {
      press(no)
      send("pointermove", { clientX: 200 })
      expect(held()).toBeNull()
    }
    press({ pointerType: "pen" })
    send("pointermove", { clientX: 200 })
    expect(held()).not.toBeNull()
  })

  it("does not start on what the row has of its own, nor follow another pointer", () => {
    const asked = vi.fn((own: string) => ({ own }))
    press({ target: { closest: asked } })
    send("pointermove", { clientX: 200 })
    expect(held()).toBeNull()
    // the grip that sorts has the role of a button
    for (const own of ["button", "a", '[role="button"]', '[role="checkbox"]']) expect(asked.mock.calls[0][0].split(", ")).toContain(own)
    press()
    send("pointermove", { clientX: 200, pointerId: 2 })
    expect(held()).toBeNull()
  })

  it("ends where a menu opens", () => {
    press()
    send("contextmenu")
    send("pointermove", { clientX: 200 })
    expect(held()).toBeNull()
  })
})

describe("songs that are held", () => {
  const take = () => {
    press()
    send("pointermove", { clientX: 200 })
  }

  it("say how many they are, and go into the playlist as the menu would put them there", () => {
    const several = songsTarget([song(3), song(1), song(2)])
    target.mockReturnValueOnce(several)
    take()
    expect(held()?.text).toBe("3 songs")
    under = { playlist: "7" }
    send("pointermove", { clientX: 20, clientY: 300 })
    expect(over()).toBe(walk)
    send("pointerup", { clientX: 20, clientY: 300 })
    expect(addToPlaylist).toHaveBeenCalledExactlyOnceWith(several, walk)
    expect(over()).toBeNull()
  })

  it("go where the pointer is let go, not where it was last seen", () => {
    take()
    under = { playlist: "7" }
    send("pointermove")
    under = null
    send("pointerup")
    expect(addToPlaylist).not.toHaveBeenCalled()
  })

  it("are put back by Escape, which does nothing else", () => {
    press()
    expect(send("keydown", { key: "Escape" })).toBe(true)
    under = { playlist: "7" }
    send("pointermove", { clientX: 200 })
    expect(send("keydown", { key: "a" })).toBe(true)
    expect(send("keydown", { key: "Escape" })).toBe(false)
    expect(over()).toBeNull()
    send("pointerup")
    expect(send("click")).toBe(false)
    expect(addToPlaylist).not.toHaveBeenCalled()
  })

  it.each([["pointercancel", {}], ["blur", {}], ["pointermove", { buttons: 0 }]])("are put back when the window loses the pointer: %s", (type, fields) => {
    take()
    under = { playlist: "7" }
    send(type, fields)
    expect(useSongDrag.getState().leaving).toBe(true)
    send("pointerup")
    expect(addToPlaylist).not.toHaveBeenCalled()
  })

  it("leave the next click alone when the button was let go outside the window", () => {
    take()
    send("blur")
    send("pointerdown")
    send("pointerup")
    expect(send("click")).toBe(true)
  })

  it("fade for 150 ms, and are gone at once with reduced motion", () => {
    take()
    send("pointerup")
    expect(useSongDrag.getState().leaving).toBe(true)
    vi.advanceTimersByTime(149)
    expect(held()).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(held()).toBeNull()
    still = true
    take()
    send("pointerup")
    expect(held()).toBeNull()
  })

  it("taken during the fade of others stay", () => {
    take()
    send("pointerup")
    take()
    vi.advanceTimersByTime(200)
    expect(held()).not.toBeNull()
    expect(useSongDrag.getState().leaving).toBe(false)
  })
})

describe("the edge of the side bar's list", () => {
  const box = { top: 100, bottom: 500 }

  it("pulls harder the nearer the pointer is, and not in the middle", () => {
    expect(edgePull(box, 300)).toBe(0)
    expect(edgePull(box, 140)).toBe(0)
    expect(edgePull(box, 120)).toBe(-0.5)
    expect(edgePull(box, 100)).toBe(-1)
    expect(edgePull(box, 480)).toBe(0.5)
    expect(edgePull(box, 500)).toBe(1)
  })

  it("scrolls the list under a resting pointer, and finds the playlist that comes there", () => {
    const list = { scrollTop: 0, getBoundingClientRect: () => box }
    press()
    under = { list }
    send("pointermove", { clientX: 20, clientY: 495 })
    expect(frames).toHaveLength(1)
    under = { list, playlist: "7" }
    frames.shift()!(1000)
    expect(list.scrollTop).toBeGreaterThan(0)
    expect(over()).toBe(walk)
    expect(frames).toHaveLength(1)
    send("pointerup", { clientX: 20, clientY: 495 })
    expect(frames).toHaveLength(0)
  })

  it("rests in the middle and at the list's end", () => {
    press()
    under = { list: { scrollTop: 0, getBoundingClientRect: () => box } }
    send("pointermove", { clientX: 20, clientY: 300 })
    frames.shift()?.(1000)
    expect(frames).toHaveLength(0)
    const end = { get scrollTop() { return 80 }, set scrollTop(_: number) {}, getBoundingClientRect: () => box }
    under = { list: end }
    send("pointermove", { clientX: 20, clientY: 495 })
    frames.shift()?.(1016)
    expect(frames).toHaveLength(0)
  })
})
