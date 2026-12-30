/**
 * Runs the real orchestrator hook against a clock-driven engine double: a
 * minimal stand-in for React's hooks, the real stores, and fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const storage = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear(),
  } as Storage

  type Effect = { deps?: unknown[]; cleanup?: void | (() => void) }
  const hooks = { refs: [] as { current: unknown }[], effects: [] as Effect[], ref: 0, effect: 0 }
  return { hooks, storage, engines: [] as unknown[], get: vi.fn(), post: vi.fn(), dead: new Set<string>(), slow: new Set<string>() }
})

vi.mock("react", () => ({
  useRef: (initial: unknown) => (h.hooks.refs[h.hooks.ref++] ??= { current: initial }),
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = h.hooks.effect++
    const prev = h.hooks.effects[i]
    if (prev && deps && deps.every((d, n) => Object.is(d, prev.deps?.[n]))) return
    if (prev?.cleanup) prev.cleanup()
    h.hooks.effects[i] = { deps, cleanup: fn() }
  },
}))

vi.mock("zustand", async () => {
  const { createStore } = await import("zustand/vanilla")
  return {
    create: (init: never) => {
      const store = createStore(init)
      return Object.assign((select: (s: unknown) => unknown) => select(store.getState()), store)
    },
  }
})

vi.mock("@/lib/api", () => ({
  api: { get: h.get, post: h.post },
  getAuroraToken: () => undefined,
  getBaseUrl: () => "http://sidecar",
  withToken: (url: string) => url,
}))
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn() }) }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ playlists: [] }) } }))

const DURATION = 60

/** Behaves like the web engine: plays in real (fake) time, fires `end`, and
 *  play() after the end starts over. */
class Engine {
  listeners = new Map<string, Set<(p?: unknown) => void>>()
  volume = 1
  loaded = false
  playing = false
  from = 0
  since = 0
  endTimer: ReturnType<typeof setTimeout> | null = null
  emit(event: string, payload?: unknown) {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(payload)
  }
  on(event: string, fn: (p?: unknown) => void) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(fn)
  }
  off(event: string, fn?: (p?: unknown) => void) {
    if (fn) this.listeners.get(event)?.delete(fn)
    else this.listeners.delete(event)
  }
  source: { url: string; format?: string; local?: boolean } | null = null
  load(source: { url: string; format?: string; local?: boolean }) {
    this.source = source
    // as the web engine: a source that does not come fails a moment later and never plays
    if (h.dead.has(source.url)) return void setTimeout(() => this.emit("loaderror", { code: 4, name: "x", message: "", format: "flac" }), 100)
    if (h.slow.has(source.url)) return
    this.loaded = true
    setTimeout(() => this.emit("load"), 100)
  }
  /** The file of a slow song is there. Aurora's own engine now does what it was told meanwhile. */
  arrive() {
    if (this.unloaded) return
    this.loaded = true
    this.emit("load")
    if (this.playing) {
      this.playing = false
      this.play()
    }
  }
  position() {
    return this.playing ? Math.min(DURATION, this.from + (Date.now() - this.since) / 1000) : this.from
  }
  private halt() {
    this.from = this.position()
    this.playing = false
    if (this.endTimer) clearTimeout(this.endTimer)
  }
  private run() {
    this.since = Date.now()
    this.playing = true
    this.endTimer = setTimeout(() => {
      this.halt()
      this.emit("end")
    }, (DURATION - this.from) * 1000)
  }
  play() {
    // as Aurora's own engine: it plays as soon as it is told to, heard or not
    if (this.source && h.slow.has(this.source.url) && !this.loaded) {
      this.since = Date.now()
      this.playing = true
    }
    if (this.playing || !this.loaded) return
    if (this.from >= DURATION) this.from = 0
    this.run()
    this.emit("play")
  }
  pause() {
    if (!this.playing) return
    this.halt()
    this.emit("pause")
  }
  stop() { this.halt(); this.from = 0 }
  unloaded = false
  unload() { this.halt(); this.loaded = false; this.unloaded = true }
  /** Times it was put elsewhere while it played. */
  jumps = 0
  seek(seconds: number) {
    const was = this.playing
    if (was) this.jumps++
    this.halt()
    this.from = seconds
    if (was) this.run()
  }
  duration() { return DURATION }
  setVolume(v: number) { this.volume = v }
  getVolume() { return this.volume }
  fades = 0
  /** How long the last fade was to take, in ms. */
  fading = 0
  fade(_from: number, to: number, ms: number) { this.volume = to; this.fades++; this.fading = ms }
  isPlaying() { return this.playing }
  isLoaded() { return this.loaded }
  resetToStart() {}
}

vi.mock("@/lib/engines/howlerEngine", () => ({
  createPlaybackEngine: () => {
    const e = new Engine()
    h.engines.push(e)
    return e
  },
  unlockAudioOutput: () => {},
}))

const song = (extra: object = {}) => ({
  id: 1, title: "T", artist: "A", album: null, duration: DURATION,
  file_path: "/music/a.mp3", source: "local", tags: [], playlists: [], ...extra,
}) as never

async function setup(settings: object = {}) {
  const { usePlayerStore } = await import("@/stores/playerStore")
  const { useSettingsStore } = await import("@/stores/settingsStore")
  const { useAudioPlayer: runAudioPlayerHook } = await import("@/hooks/useAudioPlayer")
  useSettingsStore.setState({
    crossfadeEnabled: false, crossfadeDuration: 5, crossfadeCurve: "linear",
    continuePlayback: false, respectTrims: true, replaygainMode: "off", ...settings,
  })
  const { registerSeek } = await import("@/lib/seekBridge")
  const render = () => {
    h.hooks.ref = 0
    h.hooks.effect = 0
    registerSeek(runAudioPlayerHook().seekTo)
  }
  render()
  usePlayerStore.subscribe(() => queueMicrotask(render))
  const player = () => usePlayerStore.getState()
  /** Advance time in small steps so effects run as React would between ticks. */
  const run = async (seconds: number) => {
    for (let t = 0; t < seconds * 4; t++) await vi.advanceTimersByTimeAsync(250)
  }
  const sounding = () => (h.engines as Engine[]).filter((e) => e.isPlaying())
  const posts = (id = 1) =>
    h.post.mock.calls
      .filter(([path]) => path === `/songs/${id}/played`)
      .map(([, body]) => body as { started_at: number; listened_ms: number; span_s?: number })
  /** One entry per listen, as the server keeps it: the most that was heard of it. */
  const listens = (id = 1) => {
    const rows = new Map<number, number>()
    for (const p of posts(id)) rows.set(p.started_at, Math.max(rows.get(p.started_at) ?? 0, p.listened_ms))
    return [...rows].map(([startedAt, ms]) => ({ startedAt, ms }))
  }
  /** Listens that reached half of `seconds`: what the server counts. */
  const counted = (seconds = DURATION, id = 1) => listens(id).filter((l) => l.ms >= seconds * 500)
  return { player, usePlayerStore, run, sounding, listens, counted, posts }
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("document", { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible" })
  h.storage.clear()
  h.hooks.refs.length = 0
  h.hooks.effects.length = 0
  h.engines.length = 0
  h.get.mockReset()
  h.post.mockReset().mockResolvedValue({})
  h.dead.clear()
  h.slow.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("one song on repeat-all keeps looping", () => {
  for (const [name, settings, extra, length] of [
    ["crossfade off", {}, {}, DURATION],
    ["crossfade on", { crossfadeEnabled: true }, {}, DURATION - 5],
    ["trimmed", {}, { end_time_ms: 40_000 }, 40],
    ["trimmed with crossfade", { crossfadeEnabled: true }, { end_time_ms: 40_000 }, 35],
  ] as const) {
    it(name, async () => {
      const t = await setup(settings)
      t.usePlayerStore.setState({ repeatMode: "all" })
      t.player().playSong(song(extra), [song(extra)])
      await t.run(length * 3 + 10)
      expect(t.player().isPlaying).toBe(true)
      expect(t.sounding()).toHaveLength(1)
      expect(t.sounding()[0].position()).toBeLessThan(20)
      // three whole loops and the start of a fourth
      expect(t.counted(length)).toHaveLength(3)
      expect(t.listens()).toHaveLength(4)
    })
  }
})

describe("the same song twice in a row, then another, left alone", () => {
  for (const [name, settings, fade] of [
    ["crossfade off", {}, 0],
    ["crossfade on", { crossfadeEnabled: true }, 5],
  ] as const) {
    it(`plays both copies whole and goes on: ${name}`, async () => {
      const t = await setup(settings)
      const [a, b] = [song(), song({ id: 2 })]
      t.player().playSong(a, [a, a, b])
      const heard = [[], [], []] as number[][]
      let most = 0
      for (let quarter = 0; quarter < (DURATION * 3 + 10) * 4; quarter++) {
        await t.run(0.25)
        const { queueIndex, seek, isPlaying } = t.player()
        if (isPlaying) heard[queueIndex].push(seek)
        most = Math.max(most, t.sounding().length)
      }
      expect(Math.min(...heard[1])).toBeLessThan(1)
      expect(Math.max(...heard[1])).toBeGreaterThanOrEqual(DURATION - fade - 1)
      expect(t.player().currentSong?.id).toBe(2)
      expect(t.player().queueIndex).toBe(2)
      expect(t.player().isPlaying).toBe(false)
      expect(t.sounding()).toHaveLength(0)
      expect(most).toBe(fade ? 2 : 1)
      // each copy is a listen of its own
      expect(t.listens()).toHaveLength(2)
      expect(t.counted()).toHaveLength(2)
      expect(t.counted(DURATION, 2)).toHaveLength(1)
    })
  }
})

describe("replaying the last song after the queue ended", () => {
  for (const [name, extra, replay] of [
    ["picking it again", {}, "playSong"],
    ["pressing play", {}, "togglePlay"],
    ["picking a trimmed song again", { end_time_ms: 40_000 }, "playSong"],
    ["pressing play on a trimmed song", { end_time_ms: 40_000 }, "togglePlay"],
  ] as const) {
    it(`records one new listen: ${name}`, async () => {
      const t = await setup()
      t.player().playSong(song(extra), [song(extra)])
      await t.run(DURATION + 5)
      expect(t.player().isPlaying).toBe(false)
      expect(t.listens()).toHaveLength(1)
      // at three seconds, at the threshold, and with all that was heard
      expect(t.posts()).toHaveLength(3)

      if (replay === "playSong") t.player().playSong(song(extra), [song(extra)])
      else t.player().togglePlay()
      await t.run(10)
      t.player().togglePlay()
      await t.run(5)
      t.player().togglePlay()
      expect(t.listens()).toHaveLength(2)
      expect(t.counted((extra as { end_time_ms?: number }).end_time_ms ? 40 : DURATION)).toHaveLength(1)
      await t.run(DURATION + 5)
      expect(t.player().isPlaying).toBe(false)
      expect(t.listens()).toHaveLength(2)
      expect(t.counted((extra as { end_time_ms?: number }).end_time_ms ? 40 : DURATION)).toHaveLength(2)
      const [first, second] = t.listens().map((l) => l.startedAt)
      expect(second).toBeGreaterThan(first)
    })
  }

  it("pausing and resuming mid-song records only one listen", async () => {
    const t = await setup()
    t.player().playSong(song(), [song()])
    for (let i = 0; i < 4; i++) {
      await t.run(12)
      t.player().togglePlay()
      await t.run(2)
      t.player().togglePlay()
      await t.run(0.25)
    }
    await t.run(DURATION)
    expect(t.listens()).toHaveLength(1)
  })
})

describe("what is written down", () => {
  const two = () => [song(), song({ id: 2 })]

  it("says nothing of a song left after two seconds", async () => {
    const t = await setup()
    t.player().playSong(song(), two())
    await t.run(2)
    t.player().next()
    await t.run(1)
    expect(t.posts()).toHaveLength(0)
  })

  it("writes a song that was only tried, with how much was heard", async () => {
    const t = await setup()
    t.player().playSong(song(), two())
    await t.run(12)
    t.player().next()
    await t.run(1)
    const sent = t.posts()
    expect(sent).toHaveLength(2)
    expect(sent[0].listened_ms).toBeLessThan(4000)
    expect(sent[1].listened_ms).toBeGreaterThan(11_000)
    expect(sent[1].started_at).toBe(sent[0].started_at)
    expect(t.counted()).toHaveLength(0)
  })

  it("tells at once what was heard when paused", async () => {
    const t = await setup()
    t.player().playSong(song(), two())
    await t.run(12)
    t.player().togglePlay()
    await t.run(1)
    expect(t.listens()[0].ms).toBeGreaterThan(11_000)
  })

  it("keeps the two loops of a repeating song apart", async () => {
    const t = await setup({ crossfadeEnabled: true })
    t.usePlayerStore.setState({ repeatMode: "one" })
    t.player().playSong(song(), [song()])
    await t.run(DURATION)
    const [first, second] = t.listens()
    expect(first.ms).toBeGreaterThan(50_000)
    expect(second.ms).toBeLessThan(10_000)
  })
})

describe("a song that does not load", () => {
  const failure = { code: 4, name: "x", message: "", format: "flac", bothFailed: true }
  const fail = async (status: number) => {
    const fetched = vi.fn().mockResolvedValue({ status })
    vi.stubGlobal("fetch", fetched)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const t = await setup()
    const { toast } = await import("@/lib/toast")
    vi.mocked(toast.error).mockClear()
    t.player().playSong(song({ file_path: "/music/Album/a.flac" }), [song()])
    await t.run(1)
    ;(h.engines as Engine[])[0].emit("loaderror", failure)
    await t.run(1)
    return { toast, fetched }
  }

  it("names the folder of a file that is not there", async () => {
    const { toast, fetched } = await fail(404)
    expect(fetched).toHaveBeenCalledWith("http://sidecar/api/songs/1/stream", {
      headers: { Range: "bytes=0-0" },
    })
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Failed to load "T" — the file is missing or cannot be opened in /music/Album',
    )
  })

  it("gives the engine's reason for a file that is there", async () => {
    const { toast } = await fail(206)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Failed to load "T" — FLAC is not supported by Aurora\'s audio engine yet',
    )
  })
})

describe("a song that fails", () => {
  const failure = { code: null, name: "x", message: "", bothFailed: true }
  const engines = () => h.engines as Engine[]
  const two = () => [song(), song({ id: 2 })]

  /** The first of two songs fails after ten seconds. */
  async function failing(reason?: string) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 206 }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const t = await setup()
    const { toast } = await import("@/lib/toast")
    vi.mocked(toast.error).mockClear()
    t.player().playSong(two()[0], two())
    await t.run(10)
    const fail = () => {
      engines()[0].playing = false
      engines()[0].emit("playerror", { ...failure, reason })
    }
    return { ...t, fail, toast }
  }

  it("is passed over after a moment", async () => {
    const t = await failing()
    t.fail()
    await t.run(1)
    expect(t.player().currentSong!.id).toBe(1)
    await t.run(1)
    expect(t.player().currentSong!.id).toBe(2)
    expect(t.toast.error).toHaveBeenCalledOnce()
  })

  it.each([
    ["device", 'Playback error for "T" — your speakers or headphones could not be used'],
    ["engine", 'Playback error for "T" — Aurora\'s sound engine stopped'],
  ])("says so in plain words when it is the %s", async (reason, words) => {
    const t = await failing(reason)
    t.fail()
    await t.run(1)
    expect(t.toast.error).toHaveBeenCalledExactlyOnceWith(words)
  })

  it("stays when it is paused before that, and Play starts it anew", async () => {
    const t = await failing()
    t.fail()
    await t.run(0.5)
    t.player().togglePlay()
    await t.run(5)
    expect(t.player().currentSong!.id).toBe(1)
    t.player().togglePlay()
    await t.run(5)
    expect(t.player().currentSong!.id).toBe(1)
    expect(t.sounding()).toEqual([engines()[1]])
  })

  it("is not passed over once it was started again", async () => {
    const t = await failing()
    t.fail()
    await t.run(0.5)
    t.player().playSong(two()[0], two(), null, 0)
    await t.run(5)
    expect(t.player().currentSong!.id).toBe(1)
    expect(t.sounding()).toEqual([engines()[1]])
  })

  it("is no news while nothing is meant to play", async () => {
    const t = await failing()
    t.player().togglePlay()
    await t.run(1)
    t.fail()
    await t.run(5)
    expect(t.player().currentSong!.id).toBe(1)
    expect(t.toast.error).not.toHaveBeenCalled()
  })

  it("adds nothing to the time listened", async () => {
    const t = await failing()
    t.usePlayerStore.setState({ queue: [song()], queueIndex: 0 })
    t.fail()
    await t.run(1.25)
    expect(t.listens()[0].ms).toBeLessThan(10_500)
  })
})

describe("a sound device that is gone", () => {
  const engines = () => h.engines as Engine[]

  /** The device goes after ten seconds of the first of two songs. */
  async function losing(atPlay = false) {
    const t = await setup()
    const { toast } = await import("@/lib/toast")
    vi.mocked(toast.warning).mockClear()
    t.player().playSong(song(), [song(), song({ id: 2 })])
    await t.run(10)
    const lose = () => {
      const e = engines()[0]
      e.from = e.position()
      e.playing = false
      clearTimeout(e.endTimer!)
      e.emit("devicelost", { atPlay })
    }
    return { ...t, lose, toast }
  }

  it("pauses the song at its place, and Play goes on from there", async () => {
    const t = await losing()
    t.lose()
    await t.run(30)
    expect(t.player().isPlaying).toBe(false)
    expect(t.player().currentSong!.id).toBe(1)
    expect(t.player().seek).toBeCloseTo(10, 0)
    expect(t.listens()).toHaveLength(1)
    expect(t.listens()[0].ms).toBeLessThan(10_500)
    expect(t.toast.warning).toHaveBeenCalledExactlyOnceWith(
      "Paused: your headphones or speakers are gone. Press Play to go on.",
      { id: "sound-device", duration: 6000 },
    )

    t.player().togglePlay()
    await t.run(5)
    expect(t.sounding()).toEqual([engines()[0]])
    expect(engines()[0].position()).toBeCloseTo(15, 0)
    expect(t.listens()).toHaveLength(1)
  })

  it("is named when there is none to play on", async () => {
    const t = await losing(true)
    t.lose()
    await t.run(1)
    expect(t.player().isPlaying).toBe(false)
    expect(t.toast.warning).toHaveBeenCalledExactlyOnceWith(
      "No headphones or speakers found. Connect some and press Play.",
      { id: "sound-device", duration: 6000 },
    )
  })

  it("is no news when it was the song before that lost it", async () => {
    const t = await losing()
    t.player().next()
    await t.run(1)
    t.lose()
    await t.run(1)
    expect(t.player().isPlaying).toBe(true)
    expect(t.toast.warning).not.toHaveBeenCalled()
  })
})

describe.each(["linear", "equalpower", "overlap", "lagged"])("a skip with a %s crossfade", (crossfadeCurve) => {
  const engines = () => h.engines as Engine[]
  const files = [1, 2, 3].map((id) => song({ id, file_path: `/music/${id}.mp3` }))
  const slow = (id: number) => h.slow.add(`http://sidecar/api/songs/${id}/stream`)

  async function start() {
    const t = await setup({ crossfadeEnabled: true, crossfadeCurve })
    t.player().playSong(files[0], files)
    return t
  }

  it("lets go at once of a song that was never heard", async () => {
    slow(1)
    const t = await start()
    await t.run(1)
    expect(engines()[0].isPlaying()).toBe(true)
    t.player().skip()
    await t.run(0.25)
    expect(engines()[0].unloaded).toBe(true)
    expect(engines()[0].fades).toBe(0)
    expect(t.player().isCrossfading).toBe(false)
    engines()[0].arrive()
    await t.run(1)
    expect(t.sounding()).toEqual([engines()[1]])
    expect(engines()[1].getVolume()).toBe(t.player().volume)
  })

  // the other two curves go by the clock alone
  it.runIf(["linear", "lagged"].includes(crossfadeCurve))("fades a song that comes late in only for what is left of the fade", async () => {
    slow(2)
    const t = await start()
    await t.run(5)
    t.player().skip()
    await t.run(4)
    engines()[1].arrive()
    await t.run(1.5)
    expect(engines()[1].fades).toBe(1)
    expect(engines()[1].fading).toBeLessThanOrEqual(1100)
    expect(engines()[1].fading).toBeGreaterThanOrEqual(250)
  })

  it("says that the next song is still silent only until it is heard", async () => {
    const t = await start()
    await t.run(5)
    t.player().skip()
    await t.run(0.3)
    expect(t.player().joinsLater).toBe(crossfadeCurve === "lagged")
    await t.run(6)
    expect(engines()[1].isPlaying()).toBe(true)
    expect(t.player().joinsLater).toBe(false)
  })

  it("fades out of a song that was heard, paused and gone on", async () => {
    const t = await start()
    await t.run(5)
    t.player().togglePlay()
    await t.run(1)
    t.player().togglePlay()
    await t.run(1)
    t.player().skip()
    await t.run(1)
    expect(engines()[0].isPlaying()).toBe(true)
    expect(t.player().isCrossfading).toBe(true)
    await t.run(6)
    expect(engines()[0].unloaded).toBe(true)
    expect(t.sounding()).toEqual([engines()[1]])
  })

  it.each([["the old one", [0]], ["the old one first", [0, 1]], ["the new one first", [1, 0]]])(
    "pauses both songs when the device goes and %s is told", async (_name, told) => {
      slow(2)
      const t = await start()
      await t.run(5)
      t.player().skip()
      await t.run(1)
      const incoming = engines()[1]
      const lose = (e: Engine) => {
        e.playing = false
        clearTimeout(e.endTimer!)
        e.emit("devicelost", { atPlay: false })
      }
      for (const n of told) {
        lose(engines()[n])
        await t.run(0.25)
      }
      expect(t.player().isPlaying).toBe(false)
      expect(t.player().currentSong!.id).toBe(2)
      incoming.arrive()
      await t.run(1)
      expect(t.sounding()).toEqual([])
      t.player().togglePlay()
      await t.run(1)
      expect(t.sounding()).toEqual([incoming])
    })

  it("pauses a song whose address is still looked for when the one before loses the device", async () => {
    const t = await setup({ crossfadeEnabled: true, crossfadeCurve })
    const { api } = await import("@/lib/api")
    let found: (answer: unknown) => void = () => {}
    vi.mocked(api.get).mockReturnValue(new Promise((done) => (found = done)) as never)
    const theirs = song({ id: 2, file_path: null, file_format: "mp3", source: "addon:x" })
    t.player().playSong(files[0], [files[0], theirs])
    await t.run(5)
    t.player().skip()
    await t.run(1)
    const [old, incoming] = engines()
    old.playing = false
    clearTimeout(old.endTimer!)
    old.emit("devicelost", { atPlay: false })
    await t.run(1)
    expect(t.player().isPlaying).toBe(false)
    found({ data: { type: "stream", url: "http://addon/b" } })
    await t.run(8)
    expect(t.sounding()).toEqual([])
    t.player().togglePlay()
    await t.run(1)
    expect(t.sounding()).toEqual([incoming])
    expect(incoming.getVolume()).toBe(t.player().volume)
  })
})

describe("songs of the user's server", () => {
  const served = (id: number) => song({ id, title: `S${id}`, file_path: null, file_format: "flac", source: "server:3" })
  const three = () => [served(1), served(2), served(3)]
  const engines = () => h.engines as Engine[]
  const sent = () => engines().map((e) => e.source?.url)
  const address = (id: number) => `http://sidecar/api/songs/${id}/remote-stream`
  const answering = (code: string) => ({ ok: false, status: 502, json: async () => ({ code }) })

  async function start(dead: number[] = [], settings: object = {}, answer: object = answering("unreachable")) {
    dead.forEach((id) => h.dead.add(address(id)))
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const t = await setup(settings)
    const { toast } = await import("@/lib/toast")
    vi.mocked(toast.error).mockClear()
    const { useServerStore } = await import("@/stores/serverStore")
    useServerStore.setState({ servers: [{ id: 3, name: "Attic" } as never] })
    // one message: the same words under the same id take the earlier one's place
    const said = () => [...new Set(vi.mocked(toast.error).mock.calls.map((c) => c[0]))]
    const ids = () => vi.mocked(toast.error).mock.calls.map((c) => c[1]?.id)
    return { ...t, said, ids }
  }

  it("are loaded from their one address, and the next one before it is due", async () => {
    const t = await start()
    t.player().playSong(three()[0], three())
    await t.run(1)
    expect(engines()[0].source).toMatchObject({ url: address(1), format: "flac" })
    expect(engines()[0].source!.local).toBeFalsy()
    await t.run(DURATION - 3)
    expect(sent()).toEqual([address(1), address(2)])
    await t.run(4)
    // the loaded one plays: no third engine for it
    expect(t.player().currentSong!.id).toBe(2)
    expect(sent()).toEqual([address(1), address(2)])
    expect(t.sounding()).toEqual([engines()[1]])
  })

  it("repeat one with a crossfade from the same address", async () => {
    const t = await start([], { crossfadeEnabled: true })
    t.usePlayerStore.setState({ repeatMode: "one" })
    t.player().playSong(served(1), [served(1)])
    await t.run(DURATION)
    expect(sent().length).toBeGreaterThan(1)
    expect(sent().every((url) => url === address(1))).toBe(true)
  })

  it("may be opened from the copy kept here, and only then", async () => {
    const t = await start()
    const { useKept } = await import("@/stores/keptStore")
    useKept.setState({ status: { lists: [], here: [1], bytes: 0, limit: null, left: 0, stopped: null } })
    t.player().playSong(three()[0], three())
    await t.run(DURATION - 2)
    expect(engines()[0].source).toMatchObject({ url: address(1), songId: "1", local: true })
    expect(engines()[1].source).toMatchObject({ url: address(2), songId: "2", local: false })
  })

  it("stop after two in a row that fail, with one message naming the server", async () => {
    const t = await start([1, 2, 3])
    t.player().playSong(three()[0], three())
    await t.run(8)
    expect(t.player().currentSong!.id).toBe(2)
    expect(t.player().isPlaying).toBe(false)
    expect(t.said()).toEqual(['Cannot reach "Attic"'])
    expect(t.ids().every((id) => id === "server-fault")).toBe(true)
  })

  it("count anew once a song has played", async () => {
    const t = await start([1, 3])
    const four = [...three(), served(4)]
    t.player().playSong(four[0], four)
    await t.run(DURATION + 8)
    expect(t.player().currentSong!.id).toBe(4)
    expect(t.player().isPlaying).toBe(true)
  })

  it("are asked for anew when play is pressed after they stopped", async () => {
    const t = await start([1, 2, 3])
    t.player().playSong(three()[0], three())
    await t.run(8)
    h.dead.clear()
    t.player().togglePlay()
    await t.run(1)
    expect(t.sounding()).toHaveLength(1)
    expect(t.player().currentSong!.id).toBe(2)
  })

  it("say nothing and move nowhere when one fails while nothing is meant to play", async () => {
    const t = await start([1])
    t.player().playSong(three()[0], three())
    t.player().togglePlay()
    await t.run(5)
    expect(t.said()).toEqual([])
    expect(t.player().currentSong!.id).toBe(1)
  })

  /** The network goes while the song at `address(1)` is at about its 20th second. */
  async function breakOff(settings: object = {}) {
    const t = await start([], settings)
    t.player().playSong(three()[0], three())
    await t.run(20)
    const cut = () => engines().findLast((e) => e.source?.url === address(1))!.emit("loaderror", { code: 2, name: "x", message: "" })
    return { ...t, cut, asked: () => sent().filter((url) => url === address(1)).length }
  }

  it("that breaks off is asked for once more from the same second, without a word", async () => {
    const t = await breakOff()
    t.cut()
    await t.run(2)
    expect(t.asked()).toBe(1)
    await t.run(5)
    expect(t.asked()).toBe(2)
    expect(t.sounding()).toEqual([engines()[1]])
    expect(t.sounding()[0].position()).toBeGreaterThan(19)
    expect(t.sounding()[0].position()).toBeLessThan(24)
    expect(t.player().currentSong!.id).toBe(1)
    expect(t.said()).toEqual([])
    // the same listen goes on, it is not a second one
    await t.run(15)
    expect(t.listens()).toHaveLength(1)
  })

  it("names the server only when that fails too", async () => {
    const t = await breakOff()
    h.dead.add(address(1))
    t.cut()
    await t.run(10)
    expect(t.asked()).toBe(2)
    expect(t.said()).toEqual(['Cannot reach "Attic"'])
    expect(t.player().currentSong!.id).toBe(2)
  })

  it("is not asked for over and over when it breaks off at the same place", async () => {
    const t = await breakOff()
    t.cut()
    await t.run(6)
    t.cut()
    await t.run(10)
    expect(t.asked()).toBe(2)
    expect(t.player().currentSong!.id).toBe(2)
  })

  it("has another quiet try when it has played on well past the first", async () => {
    const t = await breakOff()
    t.cut()
    await t.run(20)
    t.cut()
    await t.run(6)
    expect(t.asked()).toBe(3)
    expect(t.said()).toEqual([])
    expect(t.player().currentSong!.id).toBe(1)
  })

  it("stays paused when pause is pressed during the wait, and goes on from there on Play", async () => {
    const t = await breakOff()
    t.cut()
    await t.run(1)
    t.player().togglePlay()
    await t.run(30)
    expect(t.asked()).toBe(1)
    expect(t.sounding()).toEqual([])
    t.player().togglePlay()
    await t.run(1)
    expect(t.asked()).toBe(2)
    expect(t.sounding()[0].position()).toBeGreaterThan(19)
    expect(t.player().currentSong!.id).toBe(1)
  })

  it("is let go when Next is pressed during the wait", async () => {
    const t = await breakOff()
    t.cut()
    await t.run(1)
    t.player().next()
    await t.run(10)
    expect(t.asked()).toBe(1)
    expect(t.player().currentSong!.id).toBe(2)
    expect(t.sounding()).toHaveLength(1)
  })

  it("say what to do when the sign-in no longer works", async () => {
    const t = await start([1], {}, answering("wrong_credentials"))
    t.player().playSong(three()[0], three())
    await t.run(1)
    expect(t.said()).toEqual(['Sign in to "Attic" again, in Settings'])
  })

  it("give the engine's reason when the server does answer", async () => {
    const t = await start([1], {}, { ok: true, status: 206 })
    t.player().playSong(three()[0], three())
    await t.run(1)
    expect(t.said()).toEqual(['Failed to load "S1" — FLAC could not be played'])
  })
})

describe("an add-on song on repeat-one with a crossfade", () => {
  it("starts over at its end without a fade, from the address it has", async () => {
    const t = await setup({ crossfadeEnabled: true })
    const { api } = await import("@/lib/api")
    vi.mocked(api.get).mockResolvedValue({ data: { type: "stream", url: "http://addon/a" } })
    const theirs = song({ file_path: null, file_format: "mp3", source: "addon:x" })
    t.usePlayerStore.setState({ repeatMode: "one" })
    t.player().playSong(theirs, [theirs])
    await t.run(DURATION * 2 + 5)
    expect((h.engines as Engine[]).map((e) => e.source?.url)).toEqual(["http://addon/a"])
    expect(t.sounding()).toHaveLength(1)
    expect(t.counted()).toHaveLength(2)
  })
})

describe("a crossfade that breaks off", () => {
  const three = () => [song(), song({ id: 2 }), song({ id: 3 })]
  const curves = ["overlap", "equalpower", "lagged", "linear"] as const
  /** In the middle of the fade into the second song. */
  const midFade = async (crossfadeCurve: (typeof curves)[number], repeatMode: "none" | "one" = "none", at = DURATION - 2) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 206 }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const t = await setup({ crossfadeEnabled: true, crossfadeCurve })
    t.usePlayerStore.setState({ repeatMode })
    t.player().playSong(three()[0], three())
    await t.run(at)
    expect(t.player().isCrossfading).toBe(true)
    return t
  }
  const over = (t: Awaited<ReturnType<typeof setup>>) => {
    const { isCrossfading, crossfadeFromTitle } = t.player()
    expect({ isCrossfading, crossfadeFromTitle }).toEqual({ isCrossfading: false, crossfadeFromTitle: null })
  }

  describe.each(curves)("%s", (curve) => {
    it("is over when it has run its time", async () => {
      const t = await midFade(curve)
      await t.run(4)
      over(t)
      expect(t.sounding()).toHaveLength(1)
    })

    it("is over after Stop", async () => {
      const t = await midFade(curve)
      t.player().stop()
      await t.run(1)
      over(t)
      expect(t.sounding()).toHaveLength(0)
    })

    it("is over after Stop while a song fades into itself", async () => {
      const t = await midFade(curve, "one")
      t.player().stop()
      await t.run(1)
      over(t)
      expect(t.sounding()).toHaveLength(0)
    })

    it("is over when another queue begins without one", async () => {
      const t = await midFade(curve)
      const { useSettingsStore } = await import("@/stores/settingsStore")
      useSettingsStore.setState({ crossfadeEnabled: false })
      t.player().playSong(song({ id: 9 }), [song({ id: 9 })])
      await t.run(1)
      over(t)
      expect(t.sounding()).toHaveLength(1)
    })

    it("is over when the song that comes does not load and is passed over", async () => {
      h.dead.add("http://sidecar/api/songs/2/stream")
      const t = await midFade(curve, "none", DURATION - 4)
      await t.run(3)
      expect(t.player().currentSong?.id).toBe(3)
      over(t)
    })

    it("is over when the player goes", async () => {
      const t = await midFade(curve)
      for (const effect of h.hooks.effects) effect.cleanup?.()
      over(t)
    })
  })

  it("is not ended by the one before it", async () => {
    const t = await midFade("linear")
    t.player().next()
    await t.run(3)
    expect(t.player().isCrossfading).toBe(true)
    await t.run(3)
    over(t)
  })
})

describe("the song brought back when Aurora starts", () => {
  const songs = [song(), song({ id: 2, start_time_ms: 10_000, end_time_ms: 40_000 })]
  const start = async (id: number, seek: number) => {
    const t = await setup()
    const saved = { queueIds: [1, 2], originalQueueIds: [], currentSongId: id, currentIndex: id - 1, seek, repeatMode: "none", shuffle: false, queuePlaylistId: null }
    t.player().restoreQueue(songs, saved as never)
    await t.run(1)
    expect(t.sounding()).toHaveLength(0)
    return t
  }

  for (const [name, id, seek, from] of [
    ["goes on where it was", 1, 42, 42],
    ["starts over when it was at its end", 1, 59.5, 0],
    ["goes on inside its trim", 2, 25, 25],
    ["starts at its trim when it was not there yet", 2, 0, 10],
    ["starts over when it was at the end of its trim", 2, 39.5, 10],
  ] as const) {
    it(name, async () => {
      const t = await start(id, seek)
      expect(t.player().seek).toBe(from)
      t.player().togglePlay()
      await t.run(5)
      expect(t.sounding()).toHaveLength(1)
      expect(t.sounding()[0].position()).toBeGreaterThan(from + 4)
      expect(t.sounding()[0].position()).toBeLessThan(from + 6)
    })
  }

  it("starts at its place, and not at 0 to jump there, when Play is pressed while it loads", async () => {
    h.slow.add("http://sidecar/api/songs/1/stream")
    const t = await start(1, 42)
    t.player().togglePlay()
    await t.run(1)
    const engine = h.engines.at(-1) as Engine
    engine.arrive()
    await t.run(5)
    expect(t.sounding()).toEqual([engine])
    expect(engine.position()).toBeGreaterThan(46)
    expect(engine.jumps).toBe(0)
  })

  it("leaves the songs after it alone", async () => {
    const t = await start(1, 42)
    t.player().next()
    await t.run(1)
    t.player().jumpTo(0)
    await t.run(2)
    expect(t.player().currentSong?.id).toBe(1)
    expect(t.sounding()[0].position()).toBeLessThan(3)
  })
})

describe("Keep playing", () => {
  const cut = { end_time_ms: 40_000 }
  /** A library of the songs 1 to `size`; its list is answered after `wait` seconds. */
  const library = (size: number, { wait = 0, cannotPlay = [] as number[] } = {}) => {
    h.get.mockImplementation(async () => {
      if (wait) await new Promise((r) => setTimeout(r, wait * 1000))
      return { data: Array.from({ length: size }, (_, i) => i + 1) }
    })
    h.post.mockImplementation(async (path: string, body: { ids: number[] }) =>
      path === "/songs/by-ids" ? { data: body.ids.map((id) => song({ id, missing: cannotPlay.includes(id) })) } : {})
  }
  const ids = (songs: { id: number }[]) => songs.map((s) => s.id)

  for (const [name, extra, end] of [["to its end", {}, DURATION], ["to its cut", cut, 40]] as const) {
    describe(`after a last song that played ${name}`, () => {
      it("goes on with all others of a small library, each once", async () => {
        library(5)
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 2)
        expect(t.player().queueIndex).toBe(1)
        expect(t.player().isPlaying).toBe(true)
        expect(ids(t.player().queue).sort()).toEqual([1, 2, 3, 4, 5])
        expect(t.sounding()).toHaveLength(1)
        expect(t.sounding()[0].position()).toBeLessThan(3)
        expect(t.listens()).toHaveLength(1)
      })

      it("takes ten from anywhere in a large one", async () => {
        library(3000)
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 2)
        const added = ids(t.player().queue).slice(1)
        expect(new Set(added).size).toBe(10)
        expect(added).not.toContain(1)
        expect(Math.max(...added) - Math.min(...added)).toBeGreaterThan(100)
      })

      it("looks further when those it came upon cannot play", async () => {
        library(900, { cannotPlay: Array.from({ length: 898 }, (_, i) => i + 2) })
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 2)
        expect(ids(t.player().queue)).toEqual([1, 900])
        expect(t.player().currentSong?.id).toBe(900)
      })

      it("stops when none is left, and Play starts the song again", async () => {
        library(1)
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 2)
        expect(t.player()).toMatchObject({ isPlaying: false, queueIndex: 0 })
        expect(t.sounding()).toHaveLength(0)
        t.player().togglePlay()
        await t.run(5)
        expect(t.sounding()[0].position()).toBeLessThan(6)
        await t.run(end)
        expect(t.player().isPlaying).toBe(false)
        expect(t.listens()).toHaveLength(2)
      })

      it("stops when the library cannot be read", async () => {
        h.get.mockRejectedValue(new Error("down"))
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 2)
        expect(t.player()).toMatchObject({ isPlaying: false, queueIndex: 0 })
      })

      it("stays paused when Pause is pressed while it looks, with the songs behind it", async () => {
        library(5, { wait: 3 })
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 1)
        expect(t.sounding()).toHaveLength(0)
        t.player().togglePlay()
        await t.run(5)
        expect(t.player()).toMatchObject({ isPlaying: false, queueIndex: 0 })
        expect(t.player().queue).toHaveLength(5)
        expect(t.sounding()).toHaveLength(0)
        t.player().togglePlay()
        await t.run(end + 2)
        expect(t.player()).toMatchObject({ isPlaying: true, queueIndex: 1 })
      })

      it("leaves a song chosen meanwhile alone", async () => {
        library(5, { wait: 3 })
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 1)
        t.player().playSong(song({ id: 77 }), [song({ id: 77 })])
        await t.run(5)
        expect(ids(t.player().queue)).toEqual([77])
        expect(t.player().isPlaying).toBe(true)
      })

      it("goes on with what was added meanwhile, and not with others", async () => {
        library(5, { wait: 3 })
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        await t.run(end + 1)
        t.player().addToQueue(song({ id: 77 }))
        await t.run(5)
        expect(ids(t.player().queue)).toEqual([1, 77])
        expect(t.player().currentSong?.id).toBe(77)
      })

      it("keeps the songs when shuffle is switched off during them", async () => {
        library(5)
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        t.player().toggleShuffle()
        await t.run(end + 2)
        const now = t.player().currentSong?.id
        expect(now).not.toBe(1)
        t.player().toggleShuffle()
        expect(t.player().queue).toHaveLength(5)
        expect(t.player().queue[t.player().queueIndex].id).toBe(now)
      })

      it("stops there when the sleep timer waits for the end of the song", async () => {
        library(5)
        const t = await setup({ continuePlayback: true })
        t.player().playSong(song(extra), [song(extra)])
        t.player().setSleepTimer({ mode: "end-of-track" })
        await t.run(end + 2)
        expect(t.player()).toMatchObject({ isPlaying: false, queueIndex: 0 })
        expect(t.sounding()).toHaveLength(0)
        expect(h.get).not.toHaveBeenCalled()
      })
    })
  }
})

describe("a trim tried before it is saved", () => {
  const saved = { start_time_ms: 5000, end_time_ms: 30_000 }
  const list = () => [song(), song({ id: 2, ...saved }), song({ id: 3 })]
  const trial = async (settings: object = {}) => {
    const t = await setup({ continuePlayback: true, ...settings })
    const trim = await import("@/lib/trimPreview")
    return { ...t, ...trim, place: () => t.sounding()[0]?.position() }
  }

  for (const respectTrims of [true, false]) {
    describe(`with "Use your cuts" ${respectTrims ? "on" : "off"}`, () => {
      it("plays another song between the handles, and then the queue goes on where it was", async () => {
        const t = await trial({ respectTrims })
        t.player().playSong(song(), list(), 9)
        t.usePlayerStore.setState({ repeatMode: "all" })
        await t.run(20)
        const before = t.player()
        t.previewTrim(song({ id: 2, ...saved }), 12_000, 50_000)
        await t.run(1)
        expect(t.sounding()).toHaveLength(1)
        expect(t.place()).toBeGreaterThan(12.5)
        expect(t.place()).toBeLessThan(13.5)
        await t.run(36)
        expect(t.place()).toBeGreaterThan(48)
        await t.run(3)
        expect(t.sounding()).toHaveLength(0)
        expect(h.get).not.toHaveBeenCalled()
        t.endPreview()
        await t.run(1)
        expect(t.player()).toMatchObject({ queuePlaylistId: 9, queueIndex: 0, repeatMode: "all", isPlaying: true })
        expect(t.player().queue).toEqual(before.queue)
        expect(t.player().currentSong?.id).toBe(1)
        expect(t.sounding()).toHaveLength(1)
        expect(t.place()).toBeGreaterThan(before.seek + 0.5)
        expect(t.place()).toBeLessThan(before.seek + 1.5)
      })

      it("plays the paused song itself from the handle, and puts it back paused at its place", async () => {
        const t = await trial({ respectTrims })
        t.player().playSong(song({ id: 2, ...saved }), list())
        await t.run(10)
        t.player().togglePlay()
        await t.run(1)
        const { seek, queue } = t.player()
        for (const from of [40, 45]) {
          t.previewTrim(song({ id: 2, ...saved }), from * 1000, 50_000)
          await t.run(1)
          expect(t.place()).toBeGreaterThan(from + 0.5)
          expect(t.place()).toBeLessThan(from + 1.5)
          t.player().togglePlay()
          await t.run(1)
        }
        t.endPreview()
        await t.run(1)
        expect(t.sounding()).toHaveLength(0)
        expect(t.player()).toMatchObject({ queue, seek, queueIndex: 1, isPlaying: false })
        expect(t.player().currentSong).toMatchObject(saved)
        t.player().togglePlay()
        await t.run(1)
        expect(t.place()).toBeGreaterThan(seek + 0.5)
        expect(t.place()).toBeLessThan(seek + 1.5)
      })
    })
  }

  it("leaves a sleep timer that waits for the end of the song to the music", async () => {
    const t = await trial()
    t.player().playSong(song(), list())
    t.player().setSleepTimer({ mode: "end-of-track" })
    await t.run(20)
    t.previewTrim(song({ id: 2 }), 12_000, 15_000)
    await t.run(5)
    expect(t.player()).toMatchObject({ isPlaying: false, sleepTimer: { mode: "end-of-track" } })
    t.endPreview()
    await t.run(DURATION)
    expect(t.player()).toMatchObject({ isPlaying: false, queueIndex: 0, sleepTimer: null })
  })

  it("brings the music back paused when the headphones went meanwhile", async () => {
    const t = await trial()
    t.player().playSong(song(), list())
    await t.run(20)
    t.previewTrim(song({ id: 2 }), 12_000, 50_000)
    await t.run(2)
    ;(await import("@/lib/soundDevice")).pauseWithoutDevice()
    t.endPreview()
    await t.run(2)
    expect(t.player().currentSong?.id).toBe(1)
    expect(t.player().isPlaying).toBe(false)
    expect(t.sounding()).toHaveLength(0)
  })

  it("is heard from the handle on, without a fade", async () => {
    const t = await trial({ crossfadeEnabled: true })
    t.player().playSong(song(), list())
    await t.run(20)
    t.previewTrim(song({ id: 2 }), 12_000, 50_000)
    await t.run(1)
    expect(t.sounding()).toHaveLength(1)
    expect((t.sounding()[0] as Engine).fades).toBe(0)
  })

  it("leaves the saved queue alone meanwhile", async () => {
    const t = await trial()
    t.player().playSong(song(), list())
    await t.run(20)
    const ids = () => JSON.parse(h.storage.get("aurora-queue-v1")!).queueIds
    t.previewTrim(song({ id: 2 }), 12_000, 50_000)
    await t.run(12)
    t.player().togglePlay()
    expect(ids()).toEqual([1, 2, 3])
    t.endPreview()
    await t.run(12)
    expect(ids()).toEqual([1, 2, 3])
  })

  it("leaves a queue that came meanwhile alone", async () => {
    const t = await trial()
    t.player().playSong(song(), list())
    await t.run(20)
    t.previewTrim(song({ id: 2 }), 12_000, 50_000)
    await t.run(2)
    t.player().playSong(song({ id: 3 }), [song({ id: 3 })])
    await t.run(1)
    t.endPreview()
    await t.run(1)
    expect(t.player().queue.map((s) => s.id)).toEqual([3])
    expect(t.player().currentSong?.id).toBe(3)
  })

  it("leaves nothing behind where nothing was chosen", async () => {
    const t = await trial()
    t.previewTrim(song({ id: 2 }), 12_000, 50_000)
    await t.run(2)
    t.endPreview()
    await t.run(1)
    expect(t.player()).toMatchObject({ currentSong: null, queue: [], isPlaying: false })
    expect(t.sounding()).toHaveLength(0)
  })
})

it("counts one quick jump from the last, though the engine still names the place before them", async () => {
  const t = await setup()
  const { requestSeek } = await import("@/lib/seekBridge")
  t.player().playSong(song(), [song()])
  await t.run(2)
  vi.spyOn(t.sounding()[0], "seek").mockImplementation(() => {})
  let at = 10
  // over more than one turn of the clock that reads the engine
  for (let i = 0; i < 6; i++) {
    requestSeek((at += 5))
    await vi.advanceTimersByTimeAsync(150)
    expect(t.player().seek, `jump ${i + 1}`).toBe(at)
  }
})
