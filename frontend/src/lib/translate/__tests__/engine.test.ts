import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Order } from "../engine"

vi.hoisted(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) })
})

/** Stands for the worker: answers at once, or when the test says so. */
class FakeWorker {
  static all: FakeWorker[] = []
  static live = () => FakeWorker.all.filter((w) => !w.ended)
  static answer: (text: string) => string = (text) => text.replaceAll("línea", "line")
  static held = false
  onmessage: (e: { data: unknown }) => void = () => {}
  onerror: (e: { message: string }) => void = () => {}
  ended = false
  texts: string[] = []
  loaded: Extract<Order, { do: "load" }> | null = null
  waiting: (() => void)[] = []
  taken: string[] = []
  froms: (string | undefined)[] = []
  type: string | undefined
  constructor(_: URL, options?: WorkerOptions) {
    this.type = options?.type
    FakeWorker.all.push(this)
  }
  postMessage(order: Order) {
    if (order.do === "load") {
      this.loaded = order
      return void Promise.resolve().then(() => this.onmessage({ data: { text: "" } }))
    }
    if (order.do === "take") {
      asked.push(`took ${order.kind}`)
      this.taken.push(order.kind)
      return void Promise.resolve().then(() => this.onmessage({ data: { text: "" } }))
    }
    this.texts.push(order.text)
    this.froms.push(order.from)
    const reply = () => {
      try {
        this.onmessage({ data: { text: FakeWorker.answer(order.text) } })
      } catch (e) {
        this.onmessage({ data: { wrong: String(e) } })
      }
    }
    if (FakeWorker.held) this.waiting.push(reply)
    else void Promise.resolve().then(reply)
  }
  terminate() {
    this.ended = true
  }
}

const asked: string[] = []
const { useTranslationStore, songKey, KEPT_SONGS } = await import("@/stores/translationStore")
const { useSettingsStore } = await import("@/stores/settingsStore")
const { IDLE_MS, INDIC_KINDS, stopEngine } = await import("../engine")

const settle = () => vi.advanceTimersByTimeAsync(0)
const translate = (lines: string[], id: "es" | "ja" | "zh-Hant" = "es") => useTranslationStore.getState().translate(id, lines, lines.map(Boolean))
const english = (lines: string[], id: "es" | "ja" = "es") => useTranslationStore.getState().songs.get(songKey(id, lines))
const A = ["línea a", "línea b", "", "línea c"]
const B = ["línea d", "", "línea e"]

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("Worker", FakeWorker)
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url.replace(/.*\/translator\//, ""))
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }
  })
  FakeWorker.all = []
  FakeWorker.held = false
  FakeWorker.answer = (text) => text.replaceAll("línea", "line")
  asked.length = 0
  useTranslationStore.setState({ songs: new Map() })
  useSettingsStore.setState({ showTranslation: true })
})
afterEach(() => {
  stopEngine()
  vi.useRealTimers()
})

describe("a song in English", () => {
  it("comes verse by verse, each line at its place", async () => {
    translate(A)
    await settle()
    expect(FakeWorker.all[0].texts).toEqual(["línea a\nlínea b", "línea c"])
    expect(english(A)).toEqual({ english: ["line a", "line b", null, "line c"], verses: 2, finished: true, failed: false })
  })
  it("asks for the engine and the files the language has, and gives them over once", async () => {
    translate(A)
    await settle()
    translate(B)
    await settle()
    expect(asked).toEqual(["engine", "es/files/model", "es/files/lex", "es/files/vocab"])
    expect(FakeWorker.all).toHaveLength(1)
    translate(A, "zh-Hant")
    await settle()
    expect(asked.slice(4)).toEqual(["engine", "zh-Hant/files/model", "zh-Hant/files/lex", "zh-Hant/files/srcvocab", "zh-Hant/files/trgvocab"])
    expect(FakeWorker.all[1].loaded?.from).toBe("zh")
  })
  it("leaves out a verse whose lines got lost, and goes on", async () => {
    FakeWorker.answer = (text) => text.replaceAll("línea", "line").replace("\n", " ")
    translate(A)
    await settle()
    expect(english(A)?.english).toEqual([null, null, null, "line c"])
  })
  it("is not worked out twice", async () => {
    translate(A)
    await settle()
    translate(A)
    await settle()
    expect(FakeWorker.all[0].texts).toHaveLength(2)
  })
  it("is stopped by the next song, and picked up where it was", async () => {
    FakeWorker.held = true
    const leave = translate(A)
    await settle()
    leave()
    translate(B)
    await settle()
    const [worker] = FakeWorker.all
    worker.waiting.shift()!()
    await settle()
    expect(english(A)?.verses).toBe(0)
    expect(worker.texts).toEqual(["línea a\nlínea b", "línea d"])
    FakeWorker.held = false
    worker.waiting.shift()!()
    await settle()
    expect(english(B)?.english).toEqual(["line d", null, "line e"])
    translate(A)
    await settle()
    expect(english(A)?.english).toEqual(["line a", "line b", null, "line c"])
  })
  it("is kept for the last songs only, the one used last the longest", async () => {
    for (let i = 0; i < KEPT_SONGS; i++) {
      translate([`línea ${i}`])
      await settle()
    }
    translate(["línea 0"])
    translate(A)
    await settle()
    expect(useTranslationStore.getState().songs.size).toBe(KEPT_SONGS)
    expect(english(["línea 0"])).toBeDefined()
    expect(english(["línea 1"])).toBeUndefined()
  })
  it("says when it failed, keeps what came in, and starts anew when asked again", async () => {
    FakeWorker.answer = (text) => {
      if (text.includes("c")) throw new Error("out of memory")
      return text.replaceAll("línea", "line")
    }
    translate(A)
    await settle()
    expect(english(A)).toEqual({ english: ["line a", "line b", null, null], verses: 1, finished: false, failed: true })
    expect(FakeWorker.live()).toHaveLength(0)
    FakeWorker.answer = (text) => text.replaceAll("línea", "line")
    translate(A)
    await settle()
    expect(english(A)?.failed).toBe(false)
    expect(FakeWorker.all[1].texts).toEqual(["línea c"])
  })
  it("fails when a file is not there", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 404 }))
    translate(A)
    await settle()
    expect(english(A)?.failed).toBe(true)
    expect(FakeWorker.live()).toHaveLength(0)
  })
})

describe("a song in Telugu, Hindi or Tamil", () => {
  const TE = ["పడవ", "వాన", "", "పిల్లి"]
  const sing = (from: "te" | "ta" | "hi", lines: string[]) =>
    useTranslationStore.getState().translate("indic", lines, lines.map(Boolean), from)
  const said = (lines: string[]) => useTranslationStore.getState().songs.get(songKey("indic", lines))

  it("has its files fetched one by one, each when the one before it was taken", async () => {
    sing("te", TE)
    await settle()
    expect(asked).toEqual(INDIC_KINDS.flatMap((kind) => [`indic/files/${kind}`, `took ${kind}`]))
    expect(FakeWorker.all[0].type).toBe("module")
  })
  it("comes verse by verse, and the worker is told which of them it is", async () => {
    FakeWorker.answer = (text) => text.split("\n").map((_, i) => `Line ${i}`).join("\n")
    sing("te", TE)
    await settle()
    sing("hi", ["नाव"])
    await settle()
    expect(FakeWorker.all).toHaveLength(1)
    expect(FakeWorker.all[0].texts).toEqual(["పడవ\nవాన", "పిల్లి", "नाव"])
    expect(FakeWorker.all[0].froms).toEqual(["te", "te", "hi"])
    expect(said(TE)?.english).toEqual(["Line 0", "Line 1", null, "Line 0"])
  })
  it("asks for no more files once it is stopped", async () => {
    sing("te", TE)
    stopEngine()
    await settle()
    expect(asked).toEqual(["indic/files/engine"])
    expect(FakeWorker.all[0].taken).toEqual([])
  })
})

describe("the worker", () => {
  it("holds one language at a time", async () => {
    translate(A)
    await settle()
    translate(["紙の舟"], "ja")
    await settle()
    expect(FakeWorker.all.map((w) => w.ended)).toEqual([true, false])
  })
  it("ends a minute after the last song", async () => {
    translate(A)
    await settle()
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1000)
    translate(B)
    await settle()
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1)
    expect(FakeWorker.live()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWorker.live()).toHaveLength(0)
  })
  it("does not end under a song that takes longer, though another was left", async () => {
    FakeWorker.held = true
    translate(A)()
    translate(B)
    await settle()
    const [worker] = FakeWorker.all
    worker.waiting.shift()?.()
    await vi.advanceTimersByTimeAsync(IDLE_MS * 2)
    expect(worker.ended).toBe(false)
  })
  it("ends at once when translation is switched off, also while it works", async () => {
    FakeWorker.held = true
    const leave = translate(A)
    await settle()
    leave()
    useSettingsStore.getState().setShowTranslation(false)
    await settle()
    expect(FakeWorker.live()).toHaveLength(0)
    expect(english(A)?.failed).toBe(false)
  })
})
