import { describe, expect, it } from "vitest"
import { adopt, keysOf, levelOf, planQueue, type NativeState, type QueueSnapshot } from "../androidQueue"
import type { Song } from "@/types"

const song = (id: number, over: Partial<Song> = {}) =>
  ({ id, title: `Song ${id}`, artist: "A", duration: 100, file_path: `/m/${id}.flac`, ...over }) as Song
const queue = (...ids: number[]) => ids.map((id) => song(id))
const plain = { base: "http://127.0.0.1:5", gainMode: "off" as const, respectTrims: true }
const at = (q: Song[], queueIndex: number, over: Partial<QueueSnapshot> = {}): QueueSnapshot => ({
  queue: q, queueIndex, repeatMode: "none", currentSong: q[queueIndex], queueHistory: [], ...over,
})
const native = (over: Partial<NativeState>): NativeState => ({
  key: null, positionMs: 0, playing: true, ended: false, slept: false, ...over,
})

describe("keysOf", () => {
  it("tells two copies of one song apart", () => {
    expect(keysOf(queue(7, 8, 7))).toEqual(["7#0", "8#0", "7#1"])
  })
})

describe("levelOf", () => {
  it("is the factor of the loudness tag, the album's before the song's in album mode", () => {
    const tagged = song(1, { replaygain_track_gain: -6, replaygain_album_gain: 0 })
    expect(levelOf(tagged, "off")).toBe(1)
    expect(levelOf(tagged, "track")).toBeCloseTo(0.501, 3)
    expect(levelOf(tagged, "album")).toBe(1)
    expect(levelOf(song(2), "track")).toBe(1)
  })
})

describe("planQueue", () => {
  it("gives the whole queue, the current place, and addresses without a key", () => {
    const plan = planQueue(at(queue(1, 2, 3), 1), plain)
    expect(plan.index).toBe(1)
    expect(plan.items.map((i) => i.key)).toEqual(["1#0", "2#0", "3#0"])
    expect(plan.items[0].url).toBe("http://127.0.0.1:5/api/songs/1/stream")
    expect(JSON.stringify(plan)).not.toContain("token")
  })

  it("carries the cuts of a trimmed song, and leaves them out when cuts are off", () => {
    const q = [song(1, { start_time_ms: 10_000, end_time_ms: 70_000 })]
    expect(planQueue(at(q, 0), plain).items[0]).toMatchObject({ startMs: 10_000, endMs: 70_000, spanS: 60 })
    expect(planQueue(at(q, 0), { ...plain, respectTrims: false }).items[0]).toMatchObject({ startMs: 0, endMs: 0, spanS: 0 })
  })

  it("leaves out a song whose address has to be asked for", () => {
    const q = [song(1), song(2, { file_path: "", source: "addon:x" }), song(3)]
    const plan = planQueue(at(q, 2), plain)
    expect(plan.items.map((i) => i.songId)).toEqual([1, 3])
    expect(plan.index).toBe(1)
  })

  it("knows the address of a song of a source that comes with Aurora, in the library or not, and its cover", () => {
    const lent = { file_path: null, source: "addon:aurora.shelf", external_id: "aB3", artwork_url: "https://covers.example/a.jpg" }
    const { items } = planQueue(at([song(-5, lent), song(4, lent)], 0), plain)
    expect(items.map((i) => i.url)).toEqual(["http://127.0.0.1:5/api/addons/aurora.shelf/listen/aB3", "http://127.0.0.1:5/api/songs/4/remote-stream"])
    expect(items[0].art).toContain("/api/addons/artwork?url=https%3A%2F%2Fcovers.example%2Fa.jpg&addon=aurora.shelf")
    expect(items[0].art).not.toContain("token")
  })

  it("leaves out a song whose file is missing", () => {
    expect(planQueue(at([song(1), song(2, { file_path: null })], 0), plain).items.map((i) => i.songId)).toEqual([1])
  })

  it("sends nothing when the chosen song is such a one, rather than another", () => {
    const q = [song(1), song(2, { file_path: "", source: "addon:x" })]
    expect(planQueue(at(q, 1), plain)).toEqual({ items: [], index: 0 })
  })

  it("takes a part of a long queue, and goes round its end under repeat all", () => {
    const q = Array.from({ length: 1000 }, (_, i) => song(i + 1))
    const straight = planQueue(at(q, 990), plain)
    expect(straight.items.at(-1)!.songId).toBe(1000)
    expect(straight.items[straight.index].songId).toBe(991)
    const round = planQueue(at(q, 990, { repeatMode: "all" }), plain)
    expect(round.items[round.index].songId).toBe(991)
    expect(round.items[round.index + 10].songId).toBe(1)
    // the same part while the current song moves on a little
    expect(planQueue(at(q, 991), plain).items[0]).toEqual(straight.items[0])
  })
})

describe("adopt", () => {
  const q = queue(1, 2, 3, 4)

  it("takes over song and place, and remembers the songs gone by", () => {
    const patch = adopt(native({ key: "3#0", positionMs: 12_500 }), at(q, 0))!
    expect(patch).toMatchObject({ queueIndex: 2, seek: 12.5, isPlaying: true, duration: 100 })
    expect(patch.currentSong?.id).toBe(3)
    expect(patch.queueHistory?.map((s) => s.id)).toEqual([1, 2])
  })

  it("goes round under repeat all", () => {
    const patch = adopt(native({ key: "1#0" }), at(q, 3, { repeatMode: "all" }))!
    expect(patch.queueHistory?.map((s) => s.id)).toEqual([4])
  })

  it("takes a step back out of the history", () => {
    const patch = adopt(native({ key: "1#0" }), at(q, 1, { queueHistory: [q[0]] }))!
    expect(patch.queueHistory).toEqual([])
  })

  it("moves only the place while the song stays", () => {
    const patch = adopt(native({ key: "2#0", positionMs: 3000, playing: false }), at(q, 1))!
    expect(patch).toEqual({ seek: 3, isPlaying: false, duration: 100 })
  })

  it("says nothing about a song the window no longer has", () => {
    expect(adopt(native({ key: "9#0" }), at(q, 0))).toBeNull()
    expect(adopt(native({}), at(q, 0))).toBeNull()
  })
})
