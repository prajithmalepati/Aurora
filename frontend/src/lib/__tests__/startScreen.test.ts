import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.fn()
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string) => invoke(cmd) }))

import { waitForSidecar } from "@/lib/sidecarEvents"
import { leaveBoot } from "@/lib/leaveBoot"

type W = { __AURORA_BASE_URL__?: string; __TAURI_INTERNALS__?: unknown }

afterEach(() => {
  vi.unstubAllGlobals()
  invoke.mockReset()
  vi.useRealTimers()
})

describe("waitForSidecar", () => {
  const shell = () => {
    const w: W = { __TAURI_INTERNALS__: {} }
    vi.stubGlobal("window", w)
    return w
  }

  it("ends at once outside the desktop app", async () => {
    vi.stubGlobal("window", {})
    await waitForSidecar()
    expect(invoke).not.toHaveBeenCalled()
  })

  it("holds back until the shell names a port", async () => {
    const w = shell()
    invoke.mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValue(4321)
    let ended = false
    const wait = waitForSidecar(1).then(() => (ended = true))
    expect(ended).toBe(false)
    await wait
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(w.__AURORA_BASE_URL__).toBe("http://127.0.0.1:4321")
  })

  it("does not hang in a shell without the command", async () => {
    const w = shell()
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
  const remove = vi.fn()

  beforeEach(() => {
    remove.mockReset()
    vi.useFakeTimers()
    vi.stubGlobal("document", { getElementById: () => ({ remove }) })
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 16))
  })

  it("stays until the first songs are answered", () => {
    leaveBoot(songs)
    listener({ loading: false })
    listener({ loading: true })
    vi.advanceTimersByTime(100)
    expect(remove).not.toHaveBeenCalled()
    listener({ loading: false })
    vi.advanceTimersByTime(100)
    expect(remove).toHaveBeenCalledTimes(1)
  })

  it("never stays for good", () => {
    const then = vi.fn()
    leaveBoot(songs, then, 1000)
    vi.advanceTimersByTime(1100)
    expect(remove).toHaveBeenCalledTimes(1)
    expect(then).toHaveBeenCalledTimes(1)
  })
})
