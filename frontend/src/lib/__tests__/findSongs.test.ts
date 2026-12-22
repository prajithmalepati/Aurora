import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }))

import { api } from "@/lib/api"
import { findSongs } from "../findSongs"

/** A server with songs 1 to `total`, all of them matching. */
function library(total: number) {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    const params = new URLSearchParams(url.split("?")[1])
    const offset = Number(params.get("offset"))
    const ids = Array.from({ length: total }, (_, i) => i + 1).slice(offset, offset + Number(params.get("limit")))
    return { data: ids.map((id) => ({ id })), message: "ok" }
  })
}

const ids = async (without: number[]) => (await findSongs("blue & green", new Set(without))).map((s) => s.id)

describe("findSongs", () => {
  beforeEach(() => vi.clearAllMocks())

  it("asks the server, not the songs already loaded", async () => {
    library(20)
    expect(await ids([])).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(new URLSearchParams(vi.mocked(api.get).mock.calls[0][0].split("?")[1]).get("search")).toBe("blue & green")
  })

  it("looks past the songs to leave out", async () => {
    library(230)
    expect(await ids(Array.from({ length: 225 }, (_, i) => i + 1))).toEqual([226, 227, 228, 229, 230])
  })
})
