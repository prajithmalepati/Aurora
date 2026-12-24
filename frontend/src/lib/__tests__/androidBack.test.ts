import { beforeEach, describe, expect, it, vi } from "vitest"

const screen = vi.hoisted(() => {
  const s = {
    /** what is found on the page, by a part of the selector */
    there: {} as Record<string, unknown>,
    taken: false,
    pressed: [] as string[],
  }
  const target = (name: string) => ({
    contains: () => false,
    dispatchEvent: () => (s.pressed.push(name), !s.taken),
  })
  const found = (selector: string) => Object.entries(s.there).filter(([part]) => selector.includes(part)).map(([part]) => target(part))
  vi.stubGlobal("KeyboardEvent", class {})
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal("document", {
    activeElement: null,
    body: target("page"),
    querySelector: (selector: string) => found(selector)[0] ?? null,
    querySelectorAll: found,
  })
  return s
})
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

import { back, keepPlaces } from "../androidBack"
import { useStage } from "@/night/stage"
import { usePhoneStore } from "@/stores/phoneStore"
import { useSongStore } from "@/stores/songStore"

const settled = () => new Promise<void>((done) => queueMicrotask(done))
const view = () => useSongStore.getState().view.kind

let stop = () => {}
beforeEach(() => {
  stop()
  Object.assign(screen, { there: {}, taken: false, pressed: [] })
  useStage.setState({ lifted: false })
  useSongStore.setState({ view: { kind: "all-songs" } })
  usePhoneStore.setState({ library: false, searching: false })
  stop = keepPlaces()
})

describe("back", () => {
  it("leaves the app from the first page", () => {
    expect(back()).toBe(false)
  })

  it("closes a menu before the queue, and presses Escape in it", () => {
    screen.there = { "data-side-panel": 1, '[role="menu"]': 1 }
    expect(back()).toBe(true)
    expect(screen.pressed).toEqual(['[role="menu"]'])
  })

  it("closes the queue or the song page before the library", () => {
    usePhoneStore.setState({ library: true })
    useStage.setState({ lifted: true })
    expect(back()).toBe(true)
    expect(screen.pressed).toEqual(["page"])
    expect(usePhoneStore.getState().library).toBe(true)
  })

  it("puts the library away before it goes a page back", async () => {
    useSongStore.getState().setView({ kind: "history" })
    await settled()
    usePhoneStore.setState({ library: true })
    expect(back()).toBe(true)
    expect([usePhoneStore.getState().library, view()]).toEqual([false, "history"])
  })

  it("lets the page take it first", async () => {
    useSongStore.getState().setView({ kind: "albums" })
    await settled()
    screen.taken = true
    expect(back()).toBe(true)
    expect(view()).toBe("albums")
  })

  it("walks the pages back, the search among them, then leaves", async () => {
    useSongStore.getState().setView({ kind: "all-songs" })
    usePhoneStore.setState({ searching: true })
    await settled()
    useSongStore.getState().setView({ kind: "settings" })
    await settled()
    expect(back()).toBe(true)
    await settled()
    expect([view(), usePhoneStore.getState().searching]).toEqual(["all-songs", true])
    expect(back()).toBe(true)
    await settled()
    expect(usePhoneStore.getState().searching).toBe(false)
    expect(back()).toBe(false)
  })

  it("passes over a playlist that is gone", async () => {
    useSongStore.getState().setView({ kind: "playlist", playlistId: 9 })
    await settled()
    useSongStore.getState().setView({ kind: "history" })
    await settled()
    expect(back()).toBe(true)
    expect(view()).toBe("all-songs")
  })
})
