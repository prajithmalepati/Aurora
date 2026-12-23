import { describe, expect, it } from "vitest"
import type { Song } from "@/types"
import { stands } from "../stands"

const song = (id: number) => ({ id }) as Song
const page = [1, 2, 3, 4].map(song)
const queue = [3, 1, 9].map(song)

describe("what stands above a list", () => {
  it("is the queue with its current song in front while something is loaded", () => {
    expect(stands({ current: queue[1], queue, index: 1 }, page, 3)).toEqual({ songs: queue, at: 1, queued: true })
  })

  it("is the song alone when it is not where the queue says", () => {
    const current = song(7)
    expect(stands({ current, queue, index: 1 }, page, undefined)).toEqual({ songs: [current], at: 0, queued: false })
  })

  it("is the page's songs when nothing is loaded, the one looked at kept in front", () => {
    const nothing = { current: null, queue: [], index: 0 }
    expect(stands(nothing, page, 3)).toEqual({ songs: page, at: 2, queued: false })
    expect(stands(nothing, page, 99)).toEqual({ songs: page, at: 0, queued: false })
    expect(stands(nothing, page, undefined)).toEqual({ songs: page, at: 0, queued: false })
  })
})
