import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openDoor, obey, type Command } from "@/lib/assistant"
import { api } from "@/lib/api"
import { registerSeek } from "@/lib/seekBridge"
import { toast } from "@/lib/toast"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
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

  it("says quietly what was added, without Undo", async () => {
    const said = vi.spyOn(toast, "message")
    usePlaylistStore.setState({ fetchPlaylists: vi.fn().mockResolvedValue(undefined) })
    await run({ do: "changed", added: 3, playlist: "Evening walk" })
    await run({ do: "changed", added: 0, playlist: "Evening walk" })
    expect(said.mock.calls).toEqual([["Your assistant added 3 songs to Evening walk"]])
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

describe("a smart playlist an assistant makes", () => {
  it("is said and shown, with Undo", async () => {
    const said = vi.spyOn(toast, "success").mockReturnValue(1)
    const [remove, fetch] = [vi.fn().mockResolvedValue(undefined), vi.fn().mockResolvedValue(undefined)]
    usePlaylistStore.setState({ fetchPlaylists: vi.fn().mockResolvedValue(undefined) })
    useSmartPlaylistStore.setState({ deleteSmartPlaylist: remove, fetchSmartPlaylists: fetch })
    await run({ do: "made", smart: 9, name: "Calm nights" })
    expect(said).toHaveBeenCalledWith('Your assistant made the smart playlist "Calm nights"', expect.anything())
    expect(fetch).toHaveBeenCalled()
    const options = said.mock.calls[0][1] as unknown as { action: { label: string; onClick: () => void } }
    expect(options.action.label).toBe("Undo")
    options.action.onClick()
    expect(remove).toHaveBeenCalledWith(9)
  })
})

describe("tags an assistant puts on or takes off", () => {
  const tag = (id: number, song_ids: number[], made = false) => ({ id, name: `tag ${id}`, created_at: "then", song_ids, made })
  const put = (...tags: object[]) => obey({ do: "tagged", on: true, tags } as Command)
  const take = (...tags: object[]) => obey({ do: "tagged", on: false, tags } as Command)
  type Options = { id: string; duration: number; action: { label: string; onClick: () => void } }
  let later = 0
  let said: ReturnType<typeof vi.fn>
  const last = () => said.mock.calls.at(-1) as [string, Options]
  const undone = () => vi.mocked(api.post).mock.calls.filter(([path]) => path.startsWith("/tags/"))
  const undo = async (options: Options) => {
    options.action.onClick()
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    said = vi.spyOn(toast, "message").mockReturnValue(1) as never
    vi.spyOn(api, "get").mockResolvedValue({ data: [] })
    usePlaylistStore.setState({ fetchPlaylists: vi.fn().mockResolvedValue(undefined) })
    // the round of the test before is over
    vi.setSystemTime(Date.now() + (later += 60_000))
  })
  afterEach(() => void vi.useRealTimers())

  it("are said with Undo, which puts back what changed", async () => {
    await put(tag(1, [1, 2]), tag(2, [2], true))
    expect(last()[0]).toBe("Your assistant tagged 2 songs")
    expect(last()[1].action.label).toBe("Undo")
    await undo(last()[1])
    expect(undone()).toEqual([["/tags/untag", { tags: [tag(1, [1, 2]), tag(2, [2], true)] }]])
  })

  it("come back when they were taken off", async () => {
    await take(tag(1, [3]))
    expect(last()[0]).toBe("Your assistant took tags off 1 song")
    await undo(last()[1])
    expect(undone()).toEqual([["/tags/restore", { tags: [tag(1, [3])] }]])
  })

  it("are one message and one Undo while calls follow within ten seconds", async () => {
    await put(tag(1, [1, 2]))
    const first = last()[1]
    await vi.advanceTimersByTimeAsync(9000)
    await put(tag(1, [3]), tag(2, [1]))
    const second = last()
    expect(second[0]).toBe("Your assistant tagged 3 songs")
    expect(second[1].id).toBe(first.id)
    // the message starts its time again only when that is another one
    expect(second[1].duration).not.toBe(first.duration)
    await vi.advanceTimersByTimeAsync(9000)
    await take(tag(1, [2]), tag(3, [4]))
    expect(last()[0]).toBe("Your assistant changed the tags of 4 songs")
    expect(last()[1].id).toBe(first.id)
    await undo(last()[1])
    expect(undone()).toEqual([
      ["/tags/untag", { tags: [tag(1, [1, 3]), tag(2, [1])] }],
      ["/tags/restore", { tags: [tag(3, [4])] }],
    ])
  })

  it("are another message after ten seconds, and after Undo", async () => {
    await put(tag(1, [1]))
    const first = last()[1]
    await vi.advanceTimersByTimeAsync(10_001)
    await put(tag(1, [2]))
    const second = last()[1]
    expect(second.id).not.toBe(first.id)
    await undo(second)
    expect(undone()).toEqual([["/tags/untag", { tags: [tag(1, [2])] }]])
    await put(tag(1, [3]))
    expect(last()[0]).toBe("Your assistant tagged 1 song")
    expect(last()[1].id).not.toBe(second.id)
  })

  it("are not mentioned when nothing changed", async () => {
    await put()
    expect(said).not.toHaveBeenCalled()
  })

  it("say so when they cannot be put back", async () => {
    const failed = vi.spyOn(toast, "error").mockReturnValue(1)
    await put(tag(1, [1]))
    vi.mocked(api.post).mockRejectedValue(new Error("No"))
    await undo(last()[1])
    expect(failed).toHaveBeenCalledWith("The tags could not be put back")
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

describe("a command that comes too late", () => {
  let line: ReadableStreamDefaultController<Uint8Array>
  let close: () => void
  const say = (message: object) => line.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`))
  const replies = () => vi.mocked(api.post).mock.calls.filter(([path]) => path === "/assistant/reply").map(([, body]) => (body as { id: number }).id)
  /** A playlist whose songs come when the returned function is called. */
  const slowPlaylist = () => {
    let come = () => {}
    vi.spyOn(api, "get").mockReturnValue(new Promise((done) => (come = () => done({ data: { id: 7, songs } }))))
    return () => come()
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void (line = c) })
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(stream)).mockReturnValue(new Promise(() => {})))
    close = openDoor()
    say({ window: 4 })
    await vi.advanceTimersByTimeAsync(200)
  })
  afterEach(() => {
    close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("is not carried out after the server has given up on it", async () => {
    const come = slowPlaylist()
    say({ id: 1, do: "play", playlist: 7, shuffle: false })
    say({ id: 2, do: "control", volume: 10 })
    await vi.advanceTimersByTimeAsync(5100)
    say({ id: 3, do: "control", volume: 30 })
    come()
    await vi.advanceTimersByTimeAsync(100)
    expect(player().currentSong).toBeNull()
    expect(player().volume).toBe(0.3)
    expect(replies()).toEqual([1, 3])
  })

  it("is carried out while the server still waits", async () => {
    const come = slowPlaylist()
    say({ id: 1, do: "play", playlist: 7, shuffle: false })
    say({ id: 2, do: "control", volume: 10 })
    await vi.advanceTimersByTimeAsync(3000)
    come()
    await vi.advanceTimersByTimeAsync(100)
    expect(player().currentSong?.id).toBe(1)
    expect(player().volume).toBe(0.1)
    expect(replies()).toEqual([1, 2])
  })

  it.each([
    ["switched off", () => close()],
    ["ended by the server", () => line.close()],
  ])("is not carried out once the door is %s", async (_how, end) => {
    const come = slowPlaylist()
    say({ id: 1, do: "play", playlist: 7, shuffle: false })
    say({ id: 2, do: "control", volume: 10 })
    await vi.advanceTimersByTimeAsync(100)
    end()
    await vi.advanceTimersByTimeAsync(0)
    come()
    await vi.advanceTimersByTimeAsync(100)
    expect(player().currentSong).toBeNull()
    expect(player().volume).toBe(0.7)
  })

  it("still says what was already done in the library", async () => {
    const said = vi.spyOn(toast, "message").mockReturnValue(1)
    usePlaylistStore.setState({ fetchPlaylists: vi.fn().mockResolvedValue(undefined) })
    const come = slowPlaylist()
    say({ id: 1, do: "play", playlist: 7, shuffle: false })
    say({ do: "changed", added: 1, playlist: "Evening walk" })
    await vi.advanceTimersByTimeAsync(5100)
    come()
    await vi.advanceTimersByTimeAsync(100)
    expect(said).toHaveBeenCalledWith("Your assistant added 1 song to Evening walk")
  })
})
