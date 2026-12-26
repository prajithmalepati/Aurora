import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const check = vi.fn()
vi.mock("@tauri-apps/plugin-updater", () => ({ check: (options: unknown) => check(options) }))
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "2.2.0" }))
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }))
vi.mock("@/lib/toast", () => ({ toast: vi.fn() }))

import { toast } from "@/lib/toast"

const kept = new Map<string, string>()

/** Aurora as it starts: what was kept is still there, the rest is new. */
async function started() {
  vi.resetModules()
  const { checkForUpdates, lookedWhen } = await import("@/lib/updater")
  const { useUpdateStore } = await import("@/stores/updateStore")
  return { checkForUpdates, lookedWhen, store: useUpdateStore }
}

describe("a look for a newer version", () => {
  beforeEach(() => {
    kept.clear()
    vi.clearAllMocks()
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))
  })
  afterEach(() => vi.unstubAllGlobals())

  it("says so in the row, not in a toast, and its time is kept over a restart", async () => {
    check.mockResolvedValue(null)
    const first = await started()
    await first.checkForUpdates(true)
    expect(toast).not.toHaveBeenCalled()
    expect(first.store.getState().newest).toMatchObject({ version: "2.2.0" })
    const at = first.store.getState().newest!.at
    const again = await started()
    expect(again.store.getState().newest).toEqual({ at, version: "2.2.0" })
  })

  it("that fails says so and keeps the last good time", async () => {
    check.mockResolvedValue(null)
    const { checkForUpdates, store } = await started()
    await checkForUpdates(true)
    const good = store.getState().newest
    check.mockRejectedValue(new Error("offline"))
    await checkForUpdates(true)
    expect(store.getState()).toMatchObject({ lookFailed: true, newest: good })
    expect(toast).not.toHaveBeenCalled()
    check.mockResolvedValue(null)
    await checkForUpdates(true)
    expect(store.getState().lookFailed).toBe(false)
  })

  it("that finds one by hand raises no toast, at the start it does", async () => {
    check.mockResolvedValue({ version: "2.3.0", downloadAndInstall: vi.fn() })
    const { checkForUpdates, store } = await started()
    await checkForUpdates(true)
    expect(store.getState().status).toBe("available")
    expect(toast).not.toHaveBeenCalled()
    await checkForUpdates(false)
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it("is timed in words", async () => {
    const { lookedWhen } = await started()
    const now = new Date(2026, 11, 24, 15, 0)
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 2).getTime()
    expect(lookedWhen(at(24, 7), now)).toBe("today at 7:02 AM")
    expect(lookedWhen(at(23, 19), now)).toBe("yesterday at 7:02 PM")
    expect(lookedWhen(at(21, 7), now)).toBe("on Dec 21 at 7:02 AM")
  })

  it("asked for while one is under way is that one, and the start's toast still comes", async () => {
    check.mockResolvedValue({ version: "2.3.0", downloadAndInstall: vi.fn() })
    const { checkForUpdates } = await started()
    await Promise.all([checkForUpdates(true), checkForUpdates(false)])
    expect(check).toHaveBeenCalledOnce()
    expect(toast).toHaveBeenCalledOnce()
    await checkForUpdates(true)
    expect(check).toHaveBeenCalledTimes(2)
    expect(toast).toHaveBeenCalledOnce()
  })

  it("that answers late leaves a download alone", async () => {
    const { checkForUpdates, store } = await started()
    store.getState().setDownloading()
    check.mockResolvedValue({ version: "2.3.0", downloadAndInstall: vi.fn() })
    await checkForUpdates(true)
    expect(store.getState().status).toBe("downloading")
    store.getState().setInstalled()
    await checkForUpdates(true)
    expect(store.getState()).toMatchObject({ status: "installed", install: null })
  })

  it("gives up on an answer that does not come, and the download has longer", async () => {
    const downloadAndInstall = vi.fn()
    check.mockResolvedValue({ version: "2.3.0", downloadAndInstall })
    const { checkForUpdates, store } = await started()
    await checkForUpdates(true)
    expect(check).toHaveBeenCalledWith({ timeout: 15_000 })
    await store.getState().install!()
    // else the plugin gives the download the look's time
    expect(downloadAndInstall).toHaveBeenCalledWith(undefined, { timeout: 3_600_000 })
    check.mockRejectedValue(new Error("offline"))
    await checkForUpdates(true)
    expect(fetch).toHaveBeenCalledWith(expect.any(String), { signal: expect.any(AbortSignal) })
  })
})
