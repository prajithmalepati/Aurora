import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"

type Handler = (e: { payload: unknown }) => void
let handler: Handler | null = null
const invoke = vi.fn(async (...args: unknown[]) => void args)
const listen = vi.fn(async (_name: string, h: Handler) => {
  handler = h
  return () => {}
})

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: (n: string, h: Handler) => listen(n, h) }))

import { NativeEngine } from "../nativeEngine"

const flush = () => vi.advanceTimersByTimeAsync(0)
const send = (payload: object) => handler!({ payload })
const calls = () => invoke.mock.calls.map((c) => c[0])

async function loaded(duration = 100) {
  const e = new NativeEngine()
  e.load({ url: "x", songId: "7", local: true })
  await flush()
  const voice = (invoke.mock.calls.find((c) => c[0] === "audio_load")![1] as { voice: string }).voice
  send({ type: "load", voice, duration })
  return { e, voice }
}

beforeEach(() => {
  vi.useFakeTimers()
  invoke.mockClear()
})
afterEach(() => vi.useRealTimers())

describe("NativeEngine", () => {
  it("load sends only the song id, then events set isLoaded/duration", async () => {
    const e = new NativeEngine()
    const onLoad = vi.fn()
    const onBuf = vi.fn()
    e.on("load", onLoad)
    e.on("buffering", onBuf)
    e.load({ url: "http://x/y", songId: "7", local: true })
    expect(onBuf).toHaveBeenCalledWith(true)
    await flush()
    expect(listen).toHaveBeenCalledWith("aurora-audio", expect.any(Function))
    const [cmd, args] = invoke.mock.calls.find((c) => c[0] === "audio_load") as [
      string,
      Record<string, unknown>,
    ]
    expect(cmd).toBe("audio_load")
    expect(args.songId).toBe(7)
    expect(JSON.stringify(args)).not.toContain("http")
    expect(e.isLoaded()).toBe(false)
    send({ type: "load", voice: args.voice, duration: 12.5 })
    expect(e.isLoaded()).toBe(true)
    expect(e.duration()).toBe(12.5)
    expect(onLoad).toHaveBeenCalledWith(12.5)
  })

  it("missing song id fails the load without invoking", async () => {
    const e = new NativeEngine()
    const err = vi.fn()
    e.on("loaderror", err)
    e.load({ url: "x" })
    await flush()
    expect(err).toHaveBeenCalledTimes(1)
    expect(calls()).not.toContain("audio_load")
  })

  it("reports a load failure once when the event and the rejected invoke both arrive", async () => {
    const e = new NativeEngine()
    const err = vi.fn()
    e.on("loaderror", err)
    let reject: (r: unknown) => void = () => {}
    invoke.mockImplementationOnce(() => new Promise<undefined>((_, rej) => (reject = rej)))
    e.load({ url: "x", songId: "1", local: true })
    await flush()
    const voice = (invoke.mock.calls[0][1] as { voice: string }).voice
    send({ type: "loaderror", voice, reason: "file", message: "bad" })
    reject("bad")
    await flush()
    expect(err).toHaveBeenCalledTimes(1)
  })

  it("sends play only after the audio_load promise resolved", async () => {
    const e = new NativeEngine()
    let done: () => void = () => {}
    invoke.mockImplementationOnce(() => new Promise<undefined>((res) => (done = () => res(undefined))))
    e.load({ url: "x", songId: "1", local: true })
    e.setVolume(0.5)
    e.play()
    await flush()
    expect(calls()).toEqual(["audio_load"])
    done()
    await flush()
    expect(calls()).toEqual(["audio_load", "audio_set_volume", "audio_play"])
  })

  it.each([
    ["file", 3],
    ["format", 4],
    ["device", null],
    ["engine", null],
  ])("a loaderror reaches handlers with its reason (%s)", async (reason, code) => {
    const e = new NativeEngine()
    const err = vi.fn()
    e.on("loaderror", err)
    e.load({ url: "x", songId: "1", local: true })
    await flush()
    const voice = (invoke.mock.calls[0][1] as { voice: string }).voice
    send({ type: "loaderror", voice, reason, message: "bad.flac: nope" })
    expect(err).toHaveBeenCalledWith({ code, name: `native ${reason} error`, message: "bad.flac: nope", reason })
    expect(e.isLoaded()).toBe(false)
  })

  it("extrapolates position from the last position event while playing", async () => {
    const { e, voice } = await loaded()
    e.play()
    send({ type: "play", voice })
    send({ type: "position", voice, secs: 10 })
    expect(e.position()).toBeCloseTo(10, 2)
    vi.advanceTimersByTime(500)
    expect(e.position()).toBeCloseTo(10.5, 2)
    send({ type: "position", voice, secs: 10.4 })
    expect(e.position()).toBeCloseTo(10.4, 2)
    e.pause()
    vi.advanceTimersByTime(2000)
    expect(e.position()).toBeCloseTo(10.4, 2)
    expect(e.isPlaying()).toBe(false)
  })

  it("lets the clock run only once the engine says that it plays", async () => {
    const { e, voice } = await loaded()
    e.seek(20)
    e.play()
    expect(e.isPlaying()).toBe(true)
    vi.advanceTimersByTime(3000)
    expect(e.position()).toBe(20)
    send({ type: "play", voice })
    vi.advanceTimersByTime(500)
    expect(e.position()).toBeCloseTo(20.5, 2)
  })

  it("reports a play that the shell turns down", async () => {
    const { e } = await loaded()
    const err = vi.fn()
    e.on("playerror", err)
    invoke.mockRejectedValueOnce("audio engine has shut down")
    e.play()
    await flush()
    expect(err).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: null, reason: "engine" }))
    expect(e.isPlaying()).toBe(false)
  })

  it.each([
    ["playerror", { reason: "device", message: "m" }],
    ["devicelost", { at_play: false, message: "m" }],
  ])("stands still at its place after %s", async (type, rest) => {
    const { e, voice } = await loaded()
    e.play()
    send({ type: "play", voice })
    send({ type: "position", voice, secs: 10 })
    e.fade(0.2, 0.8, 5000)
    send({ type, voice, ...rest })
    vi.advanceTimersByTime(4000)
    expect(e.position()).toBe(10)
    expect(e.isPlaying()).toBe(false)
    expect(e.getVolume()).toBe(0.8)
  })

  it.each([true, false])("tells of a device that is gone (at Play: %s)", async (atPlay) => {
    const { e, voice } = await loaded()
    const lost = vi.fn()
    e.on("devicelost", lost)
    e.play()
    send({ type: "devicelost", voice, at_play: atPlay, message: "m" })
    expect(lost).toHaveBeenCalledExactlyOnceWith({ atPlay })
  })

  it("clamps extrapolated position to the duration", async () => {
    const { e, voice } = await loaded(5)
    send({ type: "play", voice })
    send({ type: "position", voice, secs: 4.9 })
    vi.advanceTimersByTime(5000)
    expect(e.position()).toBe(5)
  })

  it("interpolates volume through a fade and lands on the target", async () => {
    const { e } = await loaded()
    e.setVolume(1)
    e.fade(1, 0, 1000)
    expect(e.getVolume()).toBeCloseTo(1, 2)
    vi.advanceTimersByTime(250)
    expect(e.getVolume()).toBeCloseTo(0.75, 2)
    vi.advanceTimersByTime(750)
    expect(e.getVolume()).toBe(0)
    await flush()
    expect(calls()).toContain("audio_fade")
  })

  it("pause snaps an in-flight fade to its target", async () => {
    const { e } = await loaded()
    e.fade(1, 0.2, 1000)
    vi.advanceTimersByTime(300)
    e.pause()
    expect(e.getVolume()).toBe(0.2)
  })

  it("setVolume cancels a fade", async () => {
    const { e } = await loaded()
    e.fade(1, 0, 1000)
    e.setVolume(0.5)
    vi.advanceTimersByTime(500)
    expect(e.getVolume()).toBe(0.5)
  })

  it("play before load is a no-op", async () => {
    const e = new NativeEngine()
    e.play()
    await flush()
    expect(invoke).not.toHaveBeenCalled()
    expect(e.isPlaying()).toBe(false)
  })

  it("commands after load() are sent in order after audio_load", async () => {
    const e = new NativeEngine()
    e.load({ url: "x", songId: "3", local: true })
    e.setVolume(0.3)
    e.play()
    await flush()
    expect(calls()).toEqual(["audio_load", "audio_set_volume", "audio_play"])
  })

  it("resetToStart is a no-op: no seek command and the trim position is kept", async () => {
    const { e } = await loaded()
    e.seek(12)
    await flush()
    invoke.mockClear()
    e.resetToStart()
    await flush()
    expect(calls()).not.toContain("audio_seek")
    expect(e.position()).toBe(12)
  })

  it("unload is idempotent and detaches from events", async () => {
    const { e, voice } = await loaded()
    const onPlay = vi.fn()
    e.on("play", onPlay)
    e.unload()
    e.unload()
    await flush()
    expect(calls().filter((c) => c === "audio_unload")).toHaveLength(1)
    send({ type: "play", voice })
    expect(onPlay).not.toHaveBeenCalled()
    expect(e.isLoaded()).toBe(false)
  })

  it("ignores events for other voices", async () => {
    const { e } = await loaded()
    const onPlay = vi.fn()
    e.on("play", onPlay)
    send({ type: "play", voice: "someone-else" })
    send({ type: "position", voice: "someone-else", secs: 50 })
    expect(onPlay).not.toHaveBeenCalled()
    expect(e.isPlaying()).toBe(false)
  })

  it("end event emits end and stops playing", async () => {
    const { e, voice } = await loaded(8)
    const onEnd = vi.fn()
    e.on("end", onEnd)
    send({ type: "play", voice })
    send({ type: "end", voice })
    expect(onEnd).toHaveBeenCalled()
    expect(e.isPlaying()).toBe(false)
    expect(e.position()).toBe(8)
  })
})
