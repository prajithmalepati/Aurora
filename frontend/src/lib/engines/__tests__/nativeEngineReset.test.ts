import { describe, expect, it, vi } from "vitest"

const invoke = vi.fn(async (...args: unknown[]) => void args)
const listen = vi.fn(async () => () => {})

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: () => listen() }))

import { NativeEngine } from "../nativeEngine"

describe("NativeEngine startup reset", () => {
  it("resets the shell's voices once, before the first load", async () => {
    vi.useFakeTimers()
    const a = new NativeEngine()
    a.load({ url: "x", songId: "1", local: true })
    await vi.advanceTimersByTimeAsync(0)
    const b = new NativeEngine()
    b.load({ url: "x", songId: "2", local: true })
    await vi.advanceTimersByTimeAsync(0)
    const names = invoke.mock.calls.map((c) => c[0])
    expect(names.filter((n) => n === "audio_reset")).toHaveLength(1)
    expect(names.indexOf("audio_reset")).toBeLessThan(names.indexOf("audio_load"))
    expect(names.filter((n) => n === "audio_load")).toHaveLength(2)
    vi.useRealTimers()
  })
})
