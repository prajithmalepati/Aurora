import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"
import { useSettingsStore } from "@/stores/settingsStore"
import type { PlaybackEngine, PlaybackEvent } from "@/types/playback"
import { CompositeEngine } from "../compositeEngine"

class Fake implements PlaybackEngine {
  calls: string[] = []
  vol = 1
  handlers = new Map<string, Array<(p: unknown) => void>>()
  name: string
  constructor(name: string) {
    this.name = name
  }
  load = vi.fn(() => void this.calls.push("load"))
  play = vi.fn(() => void this.calls.push("play"))
  pause = vi.fn()
  stop = vi.fn()
  unload = vi.fn()
  seek = vi.fn()
  position = vi.fn(() => 3)
  duration = vi.fn(() => 9)
  setVolume = vi.fn((v: number) => void (this.vol = v))
  getVolume = vi.fn(() => this.vol)
  fade = vi.fn()
  isPlaying = vi.fn(() => true)
  isLoaded = vi.fn(() => true)
  resetToStart = vi.fn()
  on(event: PlaybackEvent, h: (p: never) => void) {
    const l = this.handlers.get(event) ?? []
    l.push(h as (p: unknown) => void)
    this.handlers.set(event, l)
  }
  off(event: PlaybackEvent) {
    this.handlers.delete(event)
  }
  fire(event: PlaybackEvent, payload?: unknown) {
    this.handlers.get(event)?.forEach((h) => h(payload))
  }
}

let webs: Fake[]
let natives: Fake[]
const make = () =>
  new CompositeEngine(
    () => {
      const f = new Fake("web")
      webs.push(f)
      return f
    },
    () => {
      const f = new Fake("native")
      natives.push(f)
      return f
    },
  )
const local = { url: "u", songId: "5", local: true }

beforeEach(() => {
  webs = []
  natives = []
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} })
  useSettingsStore.setState({ audioEngine: "native" })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("CompositeEngine routing", () => {
  it("uses native for a local song when enabled under Tauri", () => {
    make().load(local)
    expect(natives).toHaveLength(1)
    expect(webs).toHaveLength(0)
  })

  it("uses web when the setting is web", () => {
    useSettingsStore.setState({ audioEngine: "web" })
    make().load(local)
    expect(webs).toHaveLength(1)
    expect(natives).toHaveLength(0)
  })

  it("uses web outside Tauri", () => {
    vi.stubGlobal("window", {})
    make().load(local)
    expect(webs).toHaveLength(1)
  })

  it("uses web for non-local or id-less sources", () => {
    make().load({ url: "u", songId: "5", local: false })
    make().load({ url: "u", local: true })
    expect(webs).toHaveLength(2)
    expect(natives).toHaveLength(0)
  })
})

describe("CompositeEngine forwarding", () => {
  it("delivers handlers registered before load, and forwards calls and getters", () => {
    const e = make()
    const onLoad = vi.fn()
    e.on("load", onLoad)
    e.setVolume(0.4)
    e.load(local)
    const n = natives[0]
    expect(n.setVolume).toHaveBeenCalledWith(0.4)
    n.fire("load", 12)
    expect(onLoad).toHaveBeenCalledWith(12)
    e.play()
    e.seek(2)
    e.fade(1, 0, 100)
    expect(n.play).toHaveBeenCalled()
    expect(n.seek).toHaveBeenCalledWith(2)
    expect(n.fade).toHaveBeenCalledWith(1, 0, 100)
    expect(e.position()).toBe(3)
    expect(e.duration()).toBe(9)
    expect(e.isPlaying()).toBe(true)
  })

  it("play before load is a no-op and getters have safe defaults", () => {
    const e = make()
    e.play()
    expect(e.position()).toBe(0)
    expect(e.isLoaded()).toBe(false)
    expect(e.getVolume()).toBe(1)
  })

  it("off removes handlers", () => {
    const e = make()
    const h = vi.fn()
    e.on("end", h)
    e.off("end", h)
    e.load(local)
    natives[0].fire("end")
    expect(h).not.toHaveBeenCalled()
  })

  it("unload releases the inner engine", () => {
    const e = make()
    e.load(local)
    e.unload()
    e.unload()
    expect(natives[0].unload).toHaveBeenCalled()
  })
})

describe("CompositeEngine fallback", () => {
  it("swaps to web once on an early native loaderror, re-applying volume and play", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const e = make()
    const onErr = vi.fn()
    const onLoad = vi.fn()
    e.on("loaderror", onErr)
    e.on("load", onLoad)
    e.setVolume(0.6)
    e.load(local)
    e.play()
    natives[0].fire("loaderror", "bad")
    expect(natives[0].unload).toHaveBeenCalled()
    expect(webs).toHaveLength(1)
    expect(webs[0].setVolume).toHaveBeenCalledWith(0.6)
    expect(webs[0].load).toHaveBeenCalledWith(local)
    expect(webs[0].play).toHaveBeenCalled()
    expect(onErr).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith("[audio] native engine failed, using web engine", "bad")
    // the web engine's events flow; a web failure is reported, not retried
    webs[0].fire("load", 5)
    expect(onLoad).toHaveBeenCalledWith(5)
    webs[0].fire("loaderror", "web bad")
    expect(onErr).toHaveBeenCalledWith("web bad")
    expect(webs).toHaveLength(1)
  })

  it("also falls back on a native playerror before the first play", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const e = make()
    e.load(local)
    e.play()
    natives[0].fire("playerror", "output failed")
    expect(webs).toHaveLength(1)
    expect(webs[0].play).toHaveBeenCalled()
  })

  it("does not fall back after the first play event", () => {
    const e = make()
    const onErr = vi.fn()
    e.on("loaderror", onErr)
    e.load(local)
    natives[0].fire("play")
    natives[0].fire("loaderror", "late")
    expect(webs).toHaveLength(0)
    expect(onErr).toHaveBeenCalledWith("late")
  })

  it("ignores events from the engine it replaced", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const e = make()
    const onPlay = vi.fn()
    e.on("play", onPlay)
    e.load(local)
    const old = natives[0]
    old.fire("loaderror", "x")
    old.fire("play")
    expect(onPlay).not.toHaveBeenCalled()
  })
})

/** Like the web engine: there is nothing to set a volume on until load(). */
class NoVolumeBeforeLoad extends Fake {
  constructor() {
    super("web")
    this.setVolume = vi.fn((v: number) => {
      if (!this.calls.includes("load")) return
      this.calls.push(`volume ${v}`)
      this.vol = v
    })
  }
}

describe("CompositeEngine volume with an engine that ignores it before load", () => {
  it("has the volume in place after load, before play", () => {
    useSettingsStore.setState({ audioEngine: "web" })
    const engine = new NoVolumeBeforeLoad()
    const e = new CompositeEngine(() => engine)
    e.setVolume(0.2)
    e.load(local)
    e.play()
    expect(engine.calls).toEqual(["load", "volume 0.2", "play"])
  })

  it("has the volume in place on the web engine after a native fallback", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const web = new NoVolumeBeforeLoad()
    const native = new Fake("native")
    const e = new CompositeEngine(() => web, () => native)
    e.setVolume(0.3)
    e.load(local)
    e.play()
    native.fire("loaderror", "bad")
    expect(web.calls).toEqual(["load", "volume 0.3", "play"])
  })
})
