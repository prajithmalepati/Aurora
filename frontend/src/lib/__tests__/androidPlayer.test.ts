import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { startAndroidPlayer, type PlayerLink, type PlayerOrder, type PlayerReport } from "../androidPlayer"
import { api } from "@/lib/api"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), undo: vi.fn() }) }))

// no browser here: the store wants somewhere to keep things, the player a page that is or is not seen
vi.hoisted(() => {
  const kept = new Map<string, string>()
  Object.assign(globalThis, {
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
    document: { visibilityState: "hidden", addEventListener() {}, removeEventListener() {} },
    window: { setInterval, clearInterval },
  })
})

const songs = [1, 2, 3].map((id) => ({ id, title: `Song ${id}`, duration: 100, file_path: `/m/${id}.flac` }) as Song)
const quiet: PlayerReport = { key: null, positionMs: 0, playing: false, ended: false, slept: false, listens: [] }
const settle = () => new Promise((done) => setTimeout(done, 0))

let orders: PlayerOrder[]
let report: PlayerReport
let acked: number[]
let changed: () => void
let stop: () => void

beforeEach(async () => {
  usePlayerStore.getState().stop()
  orders = []
  acked = []
  report = quiet
  vi.spyOn(api, "post").mockResolvedValue({})
  const link: PlayerLink = {
    set: async (order) => void orders.push(order),
    state: async () => report,
    ack: async (seqs) => void acked.push(...seqs),
    onChanged: (run) => { changed = run },
  }
  stop = startAndroidPlayer(link)
  await settle()
  orders = []
})
afterEach(() => {
  stop()
  vi.restoreAllMocks()
})

describe("startAndroidPlayer", () => {
  it("sends a chosen song with its list", async () => {
    usePlayerStore.getState().playSong(songs[1], songs)
    await settle()
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ jump: true, index: 1, play: true, positionMs: 0, repeat: "none" })
    expect(orders[0].items).toHaveLength(3)
  })

  it("does not send back what it took over from the player", async () => {
    usePlayerStore.getState().playSong(songs[0], songs)
    await settle()
    orders = []
    report = { ...quiet, key: "3#0", positionMs: 5000, playing: true }
    changed()
    await settle()
    expect(usePlayerStore.getState()).toMatchObject({ queueIndex: 2, seek: 5, isPlaying: true })
    expect(orders).toEqual([])
  })

  it("changes the list without moving the player when the queue is edited", async () => {
    usePlayerStore.getState().playSong(songs[0], songs)
    await settle()
    orders = []
    usePlayerStore.getState().removeFromQueue(1, { quiet: true })
    await settle()
    expect(orders[0]).toMatchObject({ jump: false, play: null, positionMs: -1 })
    expect(orders[0].items?.map((i) => i.songId)).toEqual([1, 3])
  })

  it("lets the song that plays go on when it is tapped again in another list", async () => {
    usePlayerStore.getState().playSong(songs[0], songs)
    usePlayerStore.getState().updateSeek(20)
    await settle()
    orders = []
    usePlayerStore.getState().playSong(songs[0], [songs[0], songs[2]])
    await settle()
    expect(orders.map((o) => [o.jump, o.positionMs])).toEqual([[false, -1]])
  })

  it("passes on a pause, a seek and the end-of-track timer", async () => {
    usePlayerStore.getState().playSong(songs[0], songs)
    usePlayerStore.getState().togglePlay()
    usePlayerStore.getState().setSeek(42)
    usePlayerStore.getState().setSleepTimer({ mode: "end-of-track" })
    await settle()
    expect(orders.slice(1).map((o) => [o.play, o.positionMs, o.pauseAtEnd, o.jump])).toEqual([
      [false, -1, false, false],
      [null, 42_000, false, false],
      [null, -1, true, false],
    ])
  })

  it("counts each listen once and forgets the finished ones", async () => {
    const listen = { seq: 9, songId: 2, startedAt: 1000, listenedMs: 60_000, spanS: 0, done: true }
    report = { ...quiet, listens: [listen, { ...listen, seq: 10, listenedMs: 500 }] }
    changed()
    await settle()
    changed()
    await settle()
    expect(vi.mocked(api.post).mock.calls).toEqual([["/songs/2/played", { started_at: 1000, listened_ms: 60_000 }]])
    expect(acked).toContain(9)
    expect(acked).toContain(10)
  })
  it("tells of a song that is not in the library with its name, and forgets one it does not know", async () => {
    usePlayerStore.getState().playSong({ ...songs[0], id: -5, file_path: null, source: "addon:aurora.shelf", external_id: "aB3" })
    await settle()
    expect(orders[0]).toMatchObject({ jump: true, play: true })
    const listen = { seq: 11, songId: -5, startedAt: 1000, listenedMs: 60_000, spanS: 0, done: true }
    report = { ...quiet, listens: [listen, { ...listen, seq: 12, songId: -6 }] }
    changed()
    await settle()
    const song = expect.objectContaining({ external_id: "aB3", title: songs[0].title }) as unknown
    const singers = ["/addons/aurora.shelf/singers/aB3", { artist: songs[0].artist }]
    expect(vi.mocked(api.post).mock.calls).toEqual([singers, ["/addons/aurora.shelf/heard", { song, started_at: 1000, listened_ms: 60_000 }]])
    expect(acked).toContain(11)
    expect(acked).toContain(12)
  })
})
