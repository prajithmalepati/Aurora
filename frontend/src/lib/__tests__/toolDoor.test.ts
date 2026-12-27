import { afterEach, describe, expect, it, vi } from "vitest"

vi.hoisted(() => {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
})
const refresh = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock("@/components/menu/actions", () => ({ refresh }))

import { api } from "@/lib/api"
import { openToolDoor } from "@/lib/toolDoor"
import { libraryVersion } from "@/mix/stale"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("the door for other programs", () => {
  it("shows what a look brought, and closes when switched off", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue({} as never)
    const said = ': open\n\ndata: {"do":"changed"}\n\n'
    const stream = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(said)) })
    const fetch = vi.fn().mockResolvedValue(new Response(stream))
    vi.stubGlobal("fetch", fetch)
    const before = libraryVersion()
    const close = openToolDoor()
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    expect(fetch.mock.calls[0][0]).toMatch(/\/api\/tools\/window$/)
    expect(libraryVersion()).toBe(before + 1)
    close()
    expect(post).toHaveBeenCalledWith("/tools/off", {})
  })
})
