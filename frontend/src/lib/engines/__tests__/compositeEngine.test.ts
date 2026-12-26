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

  it("streams a kept song whose copy is gone, without an error", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const engine = make()
    const failed = vi.fn()
    engine.on("loaderror", failed)
    const kept = { url: "http://sidecar/api/songs/5/remote-stream", songId: "5", local: true }
    engine.load(kept)
    engine.play()
    natives[0].fire("loaderror", { code: 3, name: "native file error", message: "", reason: "file" })
    expect(webs[0].load).toHaveBeenCalledWith(kept)
    expect(webs[0].play).toHaveBeenCalled()
    expect(natives[0].unload).toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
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
  it("says whether the shell makes the sound, also after the other engine took over", () => {
    const e = make()
    e.load(local)
    expect(e.fromShell()).toBe(true)
    natives[0].fire("loaderror", "x")
    expect(e.fromShell()).toBe(false)
  })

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

  describe("in the middle of a song", () => {
    const lost = { code: null, name: "native device error", message: "", reason: "device" }
    const playing = () => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const e = make()
      const events = { load: vi.fn(), playerror: vi.fn(), loaderror: vi.fn(), devicelost: vi.fn() }
      for (const [name, handler] of Object.entries(events)) e.on(name as PlaybackEvent, handler)
      e.load(local)
      natives[0].fire("load", 9)
      e.play()
      natives[0].fire("play")
      return { e, events }
    }

    it("goes on in the web engine at the same second, without a word", () => {
      const { e, events } = playing()
      natives[0].fire("playerror", lost)
      expect(webs[0].load).toHaveBeenCalledWith(local)
      expect(webs[0].seek).toHaveBeenCalledExactlyOnceWith(3)
      expect(webs[0].play).toHaveBeenCalledOnce()
      webs[0].position.mockReturnValue(0)
      webs[0].duration.mockReturnValue(0)
      expect([e.position(), e.duration()]).toEqual([3, 9])
      webs[0].fire("load", 9)
      webs[0].position.mockReturnValue(4)
      expect(e.position()).toBe(4)
      // a second load would send the player back to the song's start
      expect(events.load).toHaveBeenCalledOnce()
      expect(events.playerror).not.toHaveBeenCalled()
    })

    it("goes where the seek bar is put meanwhile", () => {
      const { e } = playing()
      natives[0].fire("playerror", lost)
      webs[0].position.mockReturnValue(0)
      e.seek(7)
      expect(webs[0].seek).toHaveBeenLastCalledWith(7)
      expect(e.position()).toBe(7)
    })

    it("stays paused in the web engine when it failed while paused", () => {
      const { e } = playing()
      e.pause()
      natives[0].fire("playerror", lost)
      expect(webs[0].seek).toHaveBeenCalledWith(3)
      expect(webs[0].play).not.toHaveBeenCalled()
    })

    it("does so once per song", () => {
      const { events } = playing()
      natives[0].fire("playerror", lost)
      const failure = { code: 4, name: "MEDIA_ERR_SRC_NOT_SUPPORTED", message: "" }
      webs[0].fire("loaderror", failure)
      expect(natives).toHaveLength(1)
      expect(webs).toHaveLength(1)
      expect(events.loaderror).toHaveBeenCalledExactlyOnceWith({ ...failure, bothFailed: true })
    })

    it("gives the native engine's reason when the web engine has none", () => {
      const { events } = playing()
      natives[0].fire("playerror", lost)
      webs[0].fire("playerror", { code: null, name: "UNKNOWN", message: "" })
      expect(events.playerror).toHaveBeenCalledExactlyOnceWith({ ...lost, bothFailed: true })
    })

    it("passes on that the device is gone and changes no engine", () => {
      const { events } = playing()
      natives[0].fire("devicelost", { atPlay: false })
      expect(events.devicelost).toHaveBeenCalledExactlyOnceWith({ atPlay: false })
      expect(webs).toHaveLength(0)
      // it waits for Play now
      natives[0].fire("playerror", lost)
      expect(webs[0].play).not.toHaveBeenCalled()
    })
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

describe("CompositeEngine: a local file the web engine cannot decode", () => {
  const failure = { code: 4, name: "MEDIA_ERR_SRC_NOT_SUPPORTED", message: "" }
  const setup = () => {
    useSettingsStore.setState({ audioEngine: "web" })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const e = make()
    const events = { load: vi.fn(), play: vi.fn(), loaderror: vi.fn(), playerror: vi.fn() }
    for (const [name, handler] of Object.entries(events)) e.on(name as PlaybackEvent, handler)
    return { e, events }
  }

  it.each([3, 4])("is tried in the native engine, silently (code %i)", (code) => {
    const { e, events } = setup()
    e.setVolume(0.5)
    e.load(local)
    e.play()
    webs[0].fire("loaderror", { ...failure, code })

    expect(webs[0].unload).toHaveBeenCalled()
    expect(natives).toHaveLength(1)
    expect(natives[0].load).toHaveBeenCalledWith(local)
    expect(natives[0].setVolume).toHaveBeenCalledWith(0.5)
    expect(natives[0].play).toHaveBeenCalled()
    expect(events.loaderror).not.toHaveBeenCalled()
    natives[0].fire("load", 7)
    natives[0].fire("play")
    expect(events.load).toHaveBeenCalledWith(7)
    expect(events.play).toHaveBeenCalled()
  })

  it("does not start playing a preloaded song", () => {
    const { e } = setup()
    e.load(local)
    webs[0].fire("loaderror", failure)
    expect(natives[0].play).not.toHaveBeenCalled()
  })

  it("goes on where it was when decoding fails in the middle", () => {
    const { e, events } = setup()
    e.load(local)
    webs[0].fire("load", 9)
    e.play()
    webs[0].fire("play")
    webs[0].fire("loaderror", { ...failure, code: 3 })
    natives[0].fire("load", 9)

    expect(natives[0].seek).toHaveBeenCalledWith(3)
    expect(natives[0].play).toHaveBeenCalled()
    // a second load would send the player back to the song's start
    expect(events.load).toHaveBeenCalledTimes(1)
  })

  it("reports the web engine's error, once, when the native one fails too", () => {
    const { e, events } = setup()
    e.load(local)
    e.play()
    webs[0].fire("loaderror", failure)
    natives[0].fire("loaderror", "cannot decode")

    expect(events.loaderror).toHaveBeenCalledExactlyOnceWith({ ...failure, bothFailed: true })
    expect(webs).toHaveLength(1)
  })

  it.each([
    ["a network error", local, { ...failure, code: 2 }],
    ["a stream that is not a local file", { url: "u", songId: "5", local: false }, failure],
  ])("reports %s as it is", (_name, source, error) => {
    const { e, events } = setup()
    e.load(source)
    webs[0].fire("loaderror", error)
    expect(natives).toHaveLength(0)
    expect(events.loaderror).toHaveBeenCalledWith(error)
  })

  it("has nothing else to try outside the desktop app", () => {
    const { e, events } = setup()
    vi.stubGlobal("window", {})
    e.load(local)
    webs[0].fire("loaderror", failure)
    expect(natives).toHaveLength(0)
    expect(events.loaderror).toHaveBeenCalledWith(failure)
  })

  it("starts the next song in the web engine again", () => {
    const { e } = setup()
    e.load(local)
    webs[0].fire("loaderror", failure)
    const next = make()
    next.load({ url: "v", songId: "6", local: true })
    expect(webs).toHaveLength(2)
    expect(natives).toHaveLength(1)
  })
})
