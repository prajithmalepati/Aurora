import { beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.fn(async (...args: unknown[]): Promise<unknown> => void args)
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }))

const bass = [6, 5, 4, 2, 0, 0, 0, 0, 0, 0]
const flush = () => new Promise((done) => setTimeout(done, 0))
const told = () => invoke.mock.calls.filter((c) => c[0] === "audio_set_equalizer").map((c) => (c[1] as { gains: number[] | null }).gains)

async function setup() {
  const { useSettingsStore } = await import("@/stores/settingsStore")
  const { NativeEngine } = await import("../nativeEngine")
  const load = async () => {
    new NativeEngine().load({ url: "x", songId: "1", local: true })
    await flush()
  }
  return { settings: useSettingsStore, load }
}

beforeEach(() => {
  vi.resetModules()
  invoke.mockReset().mockResolvedValue(undefined)
})

describe("the equalizer of the native engine", () => {
  it("is set before the first song, and follows every change", async () => {
    const { settings, load } = await setup()
    settings.setState({ audioEngine: "native", equalizer: { on: true, gains: bass } })
    await load()
    const names = invoke.mock.calls.map((c) => c[0])
    expect(names.indexOf("audio_set_equalizer")).toBeLessThan(names.indexOf("audio_load"))
    settings.setState({ equalizer: { on: false, gains: bass } })
    await flush()
    expect(told()).toEqual([bass, null])
  })

  it("stays off while the usual engine plays the other songs, and is not mentioned while off", async () => {
    const { settings, load } = await setup()
    settings.setState({ audioEngine: "web", equalizer: { on: true, gains: bass } })
    await load()
    expect(told()).toEqual([])
    settings.setState({ audioEngine: "native" })
    await flush()
    expect(told()).toEqual([bass])
  })

  it("is told again with the next song when the call failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { settings, load } = await setup()
    settings.setState({ audioEngine: "native" })
    await load()
    invoke.mockRejectedValueOnce("no")
    settings.setState({ equalizer: { on: true, gains: bass } })
    await flush()
    await load()
    await load()
    expect(told()).toEqual([bass, bass])
  })

  it("sends only the newest value while a call is on its way", async () => {
    const { settings, load } = await setup()
    settings.setState({ audioEngine: "native" })
    await load()
    let arrive = () => {}
    invoke.mockImplementationOnce(() => new Promise<void>((done) => (arrive = done)))
    const at = (gain: number) => [gain, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    for (const gain of [1, 2, 3]) settings.setState({ equalizer: { on: true, gains: at(gain) } })
    arrive()
    await flush()
    expect(told()).toEqual([at(1), at(3)])
  })
})
