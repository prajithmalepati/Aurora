import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { draw, act, takeDown } from "@/test/miniDom"
import { SmartPlaylistView } from "../SmartPlaylistView"
import { useMenu } from "@/components/menu/store"
import { api } from "@/lib/api"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/components/menu/targets", () => ({ smartTarget: vi.fn() }))
vi.mock("@/components/layout/ViewHeader", () => ({ ViewHeader: () => null }))
vi.mock("@/components/songs/SongTable", () => ({
  SongTable: ({ songs }: { songs: { title: string }[] }) => <div>{`(${songs.map((s) => s.title).join(",")})`}</div>,
}))

/** the song lists asked for, waiting for their answer */
let waiting: ((title: string) => Promise<void>)[] = []

beforeEach(() => {
  waiting = []
  useMenu.setState({ revision: 3 })
  vi.mocked(api.get).mockImplementation((url: string) => {
    if (!url.endsWith("/songs")) return Promise.resolve({ data: { id: 1, name: "S", query: "a" } }) as never
    return new Promise((resolve) => {
      waiting.push((title) => act(async () => resolve({ data: [{ id: 1, title, artist: "x" }] })))
    }) as never
  })
})

afterEach(takeDown)

describe("a smart playlist after changes", () => {
  it("is read once when it opens, whatever was changed before", async () => {
    await draw(<SmartPlaylistView playlistId={1} />)
    expect(waiting).toHaveLength(1)
  })

  it("keeps the newest reading", async () => {
    const view = await draw(<SmartPlaylistView playlistId={1} />)
    for (const answer of [...waiting]) await answer("first")
    await act(async () => useMenu.setState({ revision: 4 }))
    const older = waiting.at(-1)!
    await act(async () => useMenu.setState({ revision: 5 }))
    await waiting.at(-1)!("newest")
    await older("older")
    expect(view.text()).toContain("(newest)")
  })
})
