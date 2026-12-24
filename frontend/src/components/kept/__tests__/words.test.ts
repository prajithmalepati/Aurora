import { describe, expect, it } from "vitest"
import type { KeptStatus } from "@/stores/keptStore"
import { keptWords, limitOf, listWords, sizeWords } from "../words"

const GB = 1024 ** 3
const list = { id: 1, playlist_id: 1, album: null, album_artist: "", songs: 24, kept: 12 }
const status = (more: Partial<KeptStatus>): KeptStatus => ({ lists: [list], bytes: 3.2 * GB, limit: 10 * GB, left: 0, stopped: null, ...more })

describe("the words about kept songs", () => {
  it("say sizes as people do", () => {
    expect([0, 410 * 1024 ** 2 / 5, 3.2 * GB, 10 * GB, 123.4 * GB].map(sizeWords)).toEqual(["0 MB", "82 MB", "3.2 GB", "10 GB", "123 GB"])
  })

  it("say how far a list is, and what stands in the way", () => {
    expect(listWords(list, null)).toBe("12 of 24 songs kept")
    expect(listWords(list, "limit")).toBe("12 of 24 songs kept (the limit is reached)")
    expect(listWords({ ...list, kept: 24 }, "limit")).toBe("24 of 24 songs kept")
    expect(listWords({ ...list, songs: 1, kept: 0 }, null)).toBe("0 of 1 song kept")
  })

  it("say how much room is used, and warn from 90 % on", () => {
    expect(keptWords(status({}))).toEqual({ text: "3.2 GB of 10 GB", warn: null })
    expect(keptWords(status({ limit: null }))).toEqual({ text: "3.2 GB", warn: null })
    expect(keptWords(status({ bytes: 8.9 * GB })).warn).toBeNull()
    expect(keptWords(status({ bytes: 9 * GB })).warn).toBe("Almost full.")
    expect(keptWords(status({ stopped: "limit" })).warn).toMatch(/^The limit is reached, so no more songs are kept\./)
    expect(keptWords(status({ stopped: "disk_full" })).warn).toMatch(/^This computer's disk is full, so no more songs are kept\./)
    expect(keptWords(status({ lists: [], bytes: 0 })).text).toMatch(/^0 MB of 10 GB\. Right-click a playlist or an album/)
  })

  it("know the limit in the choices", () => {
    expect([5 * GB, 100 * GB, null].map(limitOf)).toEqual(["5", "100", "none"])
  })
})
