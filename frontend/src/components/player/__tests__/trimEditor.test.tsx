import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import { WaveformTrimEditor } from "../WaveformTrimEditor"
import { api } from "@/lib/api"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { PlaylistDetail, PlaylistSong, Song } from "@/types"

const saved = vi.hoisted(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: () => {} })
  return kept
})
vi.mock("@/lib/api", () => ({ api: { get: vi.fn().mockResolvedValue({ data: {} }), patch: vi.fn() } }))
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), undo: vi.fn() } }))
const pass = vi.hoisted(() => ({ children }: { children: React.ReactNode }) => children)
vi.mock("@/components/ui/dialog", () => ({ Dialog: pass, DialogContent: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass }))

const song = (id: number, extra: object = {}) =>
  ({ id, title: `T${id}`, artist: "A", duration: 60, file_path: `/${id}`, source: "local", tags: [], ...extra }) as unknown as PlaylistSong & Song
const old = { start_time_ms: 5000, end_time_ms: 30_000 }
const onClose = vi.fn()
const player = () => usePlayerStore.getState()
/** The editor of song 2 in the playlist 9. Nothing is painted here: there is no canvas. */
const editor = (of = song(2, old)) => (
  <WaveformTrimEditor song={of} playlistId={9} open={false} onClose={onClose}
    onSaved={(start, end) => usePlaylistStore.getState().updateSongTiming(9, 2, start, end)} />
)

beforeEach(() => {
  player().stop()
  player().playSong(song(1), [song(1), song(2, old)], 9)
  player().setSeek(20)
  usePlaylistStore.setState({ activePlaylist: { id: 9, songs: [song(1), song(2, old)] } as unknown as PlaylistDetail })
})
afterEach(takeDown)

/** Types a new start of 0:12 into its field. */
async function typeStart(dialog: Awaited<ReturnType<typeof draw>>) {
  const field = () => dialog.all((_, el) => el.tagName === "INPUT")[0] as Record<string, (e?: unknown) => void>
  await act(async () => field().onChange({ target: { value: "0:12" } }))
  await act(async () => field().onBlur())
}

describe("trimming a song of a playlist", () => {
  it("previews what is chosen now, and closing brings the queue back", async () => {
    const dialog = await draw(editor())
    await typeStart(dialog)
    await dialog.press("Preview")
    expect(player().currentSong).toMatchObject({ id: 2, start_time_ms: 12_000, end_time_ms: 30_000 })
    expect(player()).toMatchObject({ seek: 12, isPlaying: true })
    await dialog.leave()
    expect(player().currentSong?.id).toBe(1)
    expect(player().queue.map((s) => s.id)).toEqual([1, 2])
    expect(player()).toMatchObject({ seek: 20, queuePlaylistId: 9 })
  })

  it("gives the new cut to the queue that plays the playlist, and to what is saved of it", async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: { start_time_ms: 12_000, end_time_ms: 30_000 } })
    const dialog = await draw(editor())
    await typeStart(dialog)
    await dialog.press("Preview")
    await dialog.press("Save")
    expect(onClose).toHaveBeenCalled()
    expect(player().currentSong?.id).toBe(1)
    expect(player().queue[1]).toMatchObject({ id: 2, start_time_ms: 12_000, end_time_ms: 30_000 })
    expect(JSON.parse(saved.get("aurora-queue-v1")!).cuts).toEqual({ 2: [12_000, 30_000] })
    expect(usePlaylistStore.getState().activePlaylist!.songs[1].start_time_ms).toBe(12_000)
  })

  it("leaves another playlist with the same song alone", () => {
    player().playSong(song(1), [song(1), song(2, old)], 8)
    usePlaylistStore.setState({ activePlaylist: { id: 8, songs: [song(2, old)] } as unknown as PlaylistDetail })
    usePlaylistStore.getState().updateSongTiming(9, 2, 12_000, 30_000)
    expect(player().queue[1]).toMatchObject(old)
    expect(usePlaylistStore.getState().activePlaylist!.songs[0]).toMatchObject(old)
  })

  it("has no preview for a song that is gone", async () => {
    const dialog = await draw(editor(song(2, { ...old, missing: true })))
    expect(dialog.button("Preview")?.disabled).toBe(true)
  })
})
