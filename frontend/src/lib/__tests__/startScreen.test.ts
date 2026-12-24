import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.fn()
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string) => invoke(cmd) }))

import { waitForSidecar } from "@/lib/sidecarEvents"
import { leaveBoot } from "@/lib/leaveBoot"

type W = Window & { __AURORA_BASE_URL__?: string; __TAURI_INTERNALS__?: unknown }
const w = window as W

afterEach(() => {
  delete w.__TAURI_INTERNALS__
  delete w.__AURORA_BASE_URL__
  invoke.mockReset()
  vi.useRealTimers()
})

describe("waitForSidecar", () => {
  it("ends at once outside the desktop app", async () => {
    await waitForSidecar()
    expect(invoke).not.toHaveBeenCalled()
  })

  it("holds back until the shell names a port", async () => {
    w.__TAURI_INTERNALS__ = {}
    invoke.mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValue(4321)
    let ended = false
    const wait = waitForSidecar(1).then(() => (ended = true))
    expect(ended).toBe(false)
    await wait
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(w.__AURORA_BASE_URL__).toBe("http://127.0.0.1:4321")
  })

  it("does not hang in a shell without the command", async () => {
    w.__TAURI_INTERNALS__ = {}
    invoke.mockRejectedValue(new Error("unknown command"))
    await waitForSidecar(1)
    expect(w.__AURORA_BASE_URL__).toBeUndefined()
  })
})

describe("leaveBoot", () => {
  let listener: (s: { loading: boolean }) => void
  const songs = {
    getState: () => ({ loading: false }),
    subscribe: (l: typeof listener) => ((listener = l), () => {}),
  }
  const shown = () => document.getElementById("boot") !== null

  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = '<div id="boot"></div>'
  })

  it("stays until the first songs are answered", () => {
    leaveBoot(songs)
    listener({ loading: false })
    listener({ loading: true })
    vi.advanceTimersByTime(100)
    expect(shown()).toBe(true)
    listener({ loading: false })
    vi.advanceTimersByTime(100)
    expect(shown()).toBe(false)
  })

  it("never stays for good", () => {
    leaveBoot(songs, 1000)
    vi.advanceTimersByTime(1100)
    expect(shown()).toBe(false)
  })
})
