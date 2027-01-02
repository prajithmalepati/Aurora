import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

const { useTranslatorStore, megabytes, AGAIN_MS, LOOK_MS } = await import("../translatorStore")
const { useSettingsStore } = await import("../settingsStore")

type Reply = { state: string; done?: number; reason?: string } | "down"
let replies: Reply[] = []
const asked: string[] = []
const japanese = () => useTranslatorStore.getState().languages.find((l) => l.id === "ja")!
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  asked.length = 0
  vi.stubGlobal("fetch", async (url: string, { method = "GET" }: RequestInit = {}) => {
    asked.push(`${method} ${url.replace(/.*\/api/, "")}`)
    const reply = replies.length > 1 ? replies.shift()! : replies[0]
    if (reply === "down") throw new Error("down")
    const data = { engine_ready: false, languages: [{ id: "ja", download: 51_594_117, size: 75_255_499, done: 0, ...reply }] }
    return { ok: true, json: async () => ({ data, message: "ok" }) }
  })
  useTranslatorStore.setState({ languages: [], asking: null })
  useSettingsStore.setState({ showTranslation: false })
})
afterEach(() => vi.useRealTimers())

describe("the files of a language", () => {
  it("are asked about once while none is on its way", async () => {
    replies = [{ state: "absent" }]
    await useTranslatorStore.getState().load()
    await settle(LOOK_MS * 5)
    expect(asked).toEqual(["GET /translator"])
    expect(megabytes(japanese().download)).toBe("52\u00a0MB")
  })
  it("are asked about again where there was no answer, and the button for it comes then", async () => {
    replies = ["down", { state: "absent" }]
    await useTranslatorStore.getState().load()
    expect(useTranslatorStore.getState()).toMatchObject({ known: true, languages: [] })
    await settle(AGAIN_MS)
    expect(japanese().state).toBe("absent")
    await settle(AGAIN_MS * 3)
    expect(asked).toHaveLength(2)
  })
  it("come in, are followed, and the words are shown then", async () => {
    replies = [{ state: "absent" }, { state: "loading", done: 0.1 }, { state: "loading", done: 0.6 }, { state: "ready" }]
    const { load, ask, download } = useTranslatorStore.getState()
    await load()
    ask("ja")
    void download("ja")
    expect(japanese()).toMatchObject({ state: "loading", done: 0 })
    await settle()
    expect(japanese().done).toBe(0.1)
    await settle(LOOK_MS)
    expect(japanese().done).toBe(0.6)
    expect(useSettingsStore.getState().showTranslation).toBe(false)
    await settle(LOOK_MS)
    expect(useSettingsStore.getState().showTranslation).toBe(true)
    expect(useTranslatorStore.getState().asking).toBeNull()
    await settle(LOOK_MS * 5)
    expect(asked).toEqual(["GET /translator", "POST /translator/ja", "GET /translator", "GET /translator"])
  })
  it("say why they did not come", async () => {
    replies = [{ state: "absent" }, { state: "loading" }, { state: "failed", reason: "disk_full" }]
    await useTranslatorStore.getState().load()
    await useTranslatorStore.getState().download("ja")
    await settle(LOOK_MS)
    expect(japanese()).toMatchObject({ state: "failed", reason: "disk_full" })
  })
  it("failed when Aurora's server does not answer the press", async () => {
    replies = [{ state: "absent" }, "down"]
    await useTranslatorStore.getState().load()
    await useTranslatorStore.getState().download("ja")
    expect(japanese()).toMatchObject({ state: "failed", reason: "other" })
    await settle(LOOK_MS * 3)
    expect(asked).toHaveLength(2)
  })
  it("are still followed when one look gets no answer", async () => {
    replies = [{ state: "loading", done: 0.2 }, "down", { state: "loading", done: 0.9 }]
    await useTranslatorStore.getState().load()
    await settle(LOOK_MS * 2)
    expect(japanese().done).toBe(0.9)
  })
  it("a look from before Cancel does not bring the download back", async () => {
    replies = [{ state: "loading", done: 0.2 }]
    await useTranslatorStore.getState().load()
    let late = () => {}
    const quick = globalThis.fetch
    vi.stubGlobal("fetch", (url: string, options: RequestInit = {}) =>
      new Promise((resolve) => (options.method === "DELETE" ? resolve(quick(url, options)) : (late = () => resolve(quick(url, options))))))
    await settle(LOOK_MS)
    replies = [{ state: "absent" }]
    await useTranslatorStore.getState().remove("ja")
    replies = [{ state: "loading", done: 0.3 }]
    late()
    await settle()
    expect(japanese().state).toBe("absent")
  })
})
