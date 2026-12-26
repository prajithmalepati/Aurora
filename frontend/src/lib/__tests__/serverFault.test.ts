import { afterEach, describe, expect, it, vi } from "vitest"
import { serverFault } from "@/lib/serverFault"

afterEach(() => vi.unstubAllGlobals())

describe("serverFault", () => {
  it("does not wait long for a server that says nothing", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))))
    expect(await serverFault("http://sidecar/x", "Attic", 10)).toBe('Cannot reach "Attic"')
  })

  it("leaves it to the song when the sidecar itself cannot be asked", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("failed")))
    expect(await serverFault("http://sidecar/x", "Attic")).toBeNull()
  })
})
