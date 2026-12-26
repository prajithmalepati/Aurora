import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openDoor, obey, type Command } from "@/lib/assistant"
import { api } from "@/lib/api"
import { registerSeek } from "@/lib/seekBridge"
import { toast } from "@/lib/toast"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { Song } from "@/types"

// the stores read their settings as they are imported; there is no browser here
vi.hoisted(() => {
  const kept = new Map<string, string>()
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
      clear: () => kept.clear(),
    },
  })
})

const song = (id: number) =>
  ({ id, title: `Song ${id}`, artist: "A", album: null, duration: 100, file_path: `/m/${id}.mp3`, source: "local", tags: [], playlists: [] }) as unknown as Song
const songs = [song(1), song(2), song(3)]
const player = () => usePlayerStore.getState()
const run = (command: object) => obey({ id: 1, ...command } as Command)

beforeEach(() => {
  localStorage.clear()
  player().stop()
  usePlayerStore.setState({ repeatMode: "none", volume: 0.7 })
  vi.spyOn(api, "post").mockImplementation(async (path: string, body: unknown) => {
    if (path === "/songs/by-ids") return { data: (body as { ids: number[] }).ids.map((id) => songs[id - 1]) } as never
    return {} as never
  })
})
afterEach(() => {
  registerSeek(null)
  vi.restoreAllMocks()
})

describe("an assistant's commands", () => {
  it("plays songs by id, in their order", async () => {
    await run({ do: "play", ids: [3, 1], shuffle: false })
    expect(player().currentSong?.id).toBe(3)
    expect(player().queue.map((s) => s.id)).toEqual([3, 1])
    expect(player().isPlaying).toBe(true)
  })

  it("plays a playlist as its own page does, so its fades go with it", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: { id: 7, songs } })
    await run({ do: "play", playlist: 7, shuffle: false })
    expect(player().queuePlaylistId).toBe(7)
    expect(player().queue).toHaveLength(3)
  })

  it("queues next and at the end", async () => {
    player().playSong(songs[0])
    await run({ do: "queue", ids: [3], where: "end" })
    await run({ do: "queue", ids: [2], where: "next" })
    expect(player().queue.map((s) => s.id)).toEqual([1, 2, 3])
  })

  it("works the buttons", async () => {
    const seek = vi.fn()
    registerSeek(seek)
    player().playSong(songs[0], songs)
    await run({ do: "control", action: "pause", volume: 20, repeat: "one", shuffle: true })
    expect(player()).toMatchObject({ isPlaying: false, volume: 0.2, repeatMode: "one", isShuffled: true })
    await run({ do: "control", action: "resume", shuffle: false, seek_seconds: 42 })
    expect(player().isPlaying).toBe(true)
    expect(seek).toHaveBeenLastCalledWith(42)
    await run({ do: "control", action: "next" })
    expect(player().currentSong?.id).toBe(2)
    await run({ do: "control", action: "previous" })
    expect(player().currentSong?.id).toBe(1)
    player().playSong({ ...songs[1], start_time_ms: 60_000 }, songs)
    player().setSeek(80)
    await run({ do: "control", action: "previous" })
    expect(seek).toHaveBeenLastCalledWith(60)
    expect(player().currentSong?.id).toBe(2)
  })

  it("says so when there is nothing to play", async () => {
    await expect(run({ do: "control", action: "resume" })).rejects.toThrow("Nothing to play")
  })

  it("says quietly what was added and tagged, without Undo", async () => {
    const said = vi.spyOn(toast, "message")
    usePlaylistStore.setState({ fetchPlaylists: vi.fn().mockResolvedValue(undefined) })
    await run({ do: "changed", added: 3, playlist: "Evening walk" })
    await run({ do: "changed", tagged: 1 })
    await run({ do: "changed", added: 0, playlist: "Evening walk" })
    expect(said.mock.calls).toEqual([["Your assistant added 3 songs to Evening walk"], ["Your assistant tagged 1 song"]])
  })

  it("says a playlist was made, with Undo", async () => {
    const said = vi.spyOn(toast, "success")
    const remove = vi.fn().mockResolvedValue(undefined)
    usePlaylistStore.setState({ deletePlaylist: remove, fetchPlaylists: vi.fn().mockResolvedValue(undefined) })
    await run({ do: "made", playlist: 9, name: "Night" })
    expect(said).toHaveBeenCalledWith('Your assistant made the playlist "Night"', expect.anything())
    const options = said.mock.calls[0][1] as unknown as { action: { label: string; onClick: () => void } }
    expect(options.action.label).toBe("Undo")
    options.action.onClick()
    expect(remove).toHaveBeenCalledWith(9)
  })
})

describe("what the window tells the server", () => {
  it("speaks on a change and a jump, not at every tick", async () => {
    vi.useFakeTimers()
    const sent: { path: string; body: Record<string, unknown> }[] = []
    vi.spyOn(api, "post").mockImplementation(async (path: string, body: unknown) => {
      sent.push({ path, body: body as Record<string, unknown> })
      return {} as never
    })
    const stream = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('data: {"window":4}\n\n')) })
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)))
    const states = () => sent.filter((s) => s.path === "/assistant/state").map((s) => s.body)

    const close = openDoor()
    await vi.advanceTimersByTimeAsync(200)
    expect(states()).toHaveLength(1)
    player().playSong(songs[0], songs)
    await vi.advanceTimersByTimeAsync(200)
    expect(states().at(-1)).toMatchObject({ window: 4, song: 1, playing: true, queue: [1, 2, 3], index: 0 })
    const before = states().length
    for (let second = 1; second <= 5; second++) {
      await vi.advanceTimersByTimeAsync(1000)
      player().updateSeek(second)
    }
    expect(states()).toHaveLength(before)
    player().updateSeek(60)
    await vi.advanceTimersByTimeAsync(200)
    expect(states().at(-1)).toMatchObject({ position: 60 })

    close()
    expect(sent.at(-1)?.path).toBe("/assistant/off")
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
