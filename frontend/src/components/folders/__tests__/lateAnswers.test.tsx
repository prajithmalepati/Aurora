import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { draw, act, takeDown } from "@/test/miniDom"
import { FoldersView } from "../FoldersView"
import { useMenu } from "@/components/menu/store"
import { api } from "@/lib/api"

vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const playSong = vi.hoisted(() => vi.fn())
const shuffled = vi.hoisted(() => vi.fn((list: unknown[]) => [...list].reverse()))
vi.mock("@/lib/shuffled", () => ({ shuffled }))
vi.mock("@/stores/playerStore", () => ({
  usePlayerStore: Object.assign((pick: (s: unknown) => unknown) => pick({ playSong }), { getState: () => ({ queueSeq: 1 }) }),
}))
vi.mock("@/stores/revealStore", () => ({ useReveal: { subscribe: () => () => {} } }))
vi.mock("@/stores/importStore", () => ({ useImportStore: { getState: () => ({}) } }))
vi.mock("../makePlaylists", () => ({ makeFolderPlaylists: vi.fn() }))
vi.mock("@/components/menu/MoreButton", () => ({ MoreButton: () => null }))
vi.mock("@/components/menu/menuProps", () => ({ menuProps: () => ({}) }))
const folderTarget = vi.hoisted(() => vi.fn())
vi.mock("@/components/menu/targets", () => ({ ALL_SONGS: "100000", folderTarget }))
// the head is its words and Play, the list its titles
vi.mock("@/components/layout/ViewHeader", () => ({
  ViewHeader: ({ title, pending, onPlay, onShuffle, menu }: Record<"onPlay" | "onShuffle" | "menu", () => void> & { title: string; pending?: boolean }) => (
    <header>
      {`[${title}${pending ? " pending" : ""}]`}
      {onShuffle && <button onClick={onShuffle}>Shuffle</button>}
      {onPlay && <button onClick={onPlay}>Play</button>}
      {menu && <button onClick={menu}>More</button>}
    </header>
  ),
}))
vi.mock("@/components/songs/SongTable", () => ({
  SongTable: ({ songs, tools }: { songs: { title: string }[]; tools: React.ReactNode }) => (
    <div>{tools}{`(${songs.map((s) => s.title).join(",")})`}</div>
  ),
}))

const folder = (name: string) => ({ name, path: `/m/${name}`, song_count: 1, subfolders: [] })
const songs = (names: string[], total: number) => ({
  data: names.map((title) => ({ id: title.charCodeAt(0), title, artist: "x" })),
  meta: { total },
})

/** what the song lists asked for are waiting for */
let waiting: { url: string; answer: (name: string | string[], total?: number) => Promise<void> }[] = []

afterEach(takeDown)

beforeEach(() => {
  waiting = []
  playSong.mockClear()
  useMenu.setState({ revision: 0, visit: null })
  vi.mocked(api.get).mockImplementation((url: string) => {
    if (url === "/folders") return Promise.resolve({ data: { folders: [folder("A"), folder("B")] } }) as never
    if (url === "/watch") return Promise.resolve({ data: [] }) as never
    return new Promise((resolve) => {
      waiting.push({ url, answer: (name, total) => act(async () => resolve(songs([name].flat(), total ?? [name].flat().length))) })
    }) as never
  })
})

const open = async (view: Awaited<ReturnType<typeof draw>>, name: string) => {
  const row = view.all((props) => props.title === `/m/${name}`)[0]
  await act(async () => (row.onClick as () => void)())
}

describe("folders, when an answer is late", () => {
  it("shows the folder last opened", async () => {
    const view = await draw(<FoldersView />)
    await open(view, "B")
    await waiting[1].answer("Bee")
    await waiting[0].answer("Ay")
    expect(view.text()).toMatch(/^\[B\].*\(Bee\)/)
  })

  it("keeps Play in its place while the songs of the folder are on their way, and it plays only those", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("Ay")
    await open(view, "B")
    expect(view.text()).toContain("[B pending]")
    await view.press("Play")
    await view.press("Shuffle")
    expect(playSong).not.toHaveBeenCalled()
    await waiting[1].answer("Bee")
    await view.press("Play")
    expect(playSong.mock.calls.map(([song]) => song.title)).toEqual(["Bee"])
  })

  it("plays the whole folder, also when Play was pressed while only its first songs were here", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("Ay", 2)
    await view.press("Play")
    expect(playSong).not.toHaveBeenCalled()
    await waiting[1].answer(["Ay", "Bee"])
    const [song, list, , , from] = playSong.mock.calls[0]
    expect(song.title).toBe("Ay")
    expect(list.map((s: { title: string }) => s.title)).toEqual(["Ay", "Bee"])
    expect(from).toEqual({ kind: "folder", path: "/m/A" })
  })

  it("shows what the Subfolders switch says now", async () => {
    const view = await draw(<FoldersView />)
    await view.press("Subfolders")
    await view.press("Subfolders")
    await view.press("Subfolders")
    expect(view.text()).toContain("pending")
    await waiting[3].answer("without")
    await waiting[2].answer("with")
    await waiting[1].answer("without")
    await waiting[0].answer("with")
    expect(view.text()).toMatch(/^\[A\].*\(without\)/)
  })

  it("leaves a late reading after a change behind when the switch has moved", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("with")
    await act(async () => useMenu.setState({ revision: 1 }))
    await view.press("Subfolders")
    await waiting[2].answer("without")
    await waiting[1].answer("with")
    expect(view.text()).toContain("(without)")
  })
})

describe("the page's own menu", () => {
  it("is about the songs the switch shows", async () => {
    const view = await draw(<FoldersView />)
    await view.press("Subfolders")
    await view.press("More")
    expect(folderTarget).toHaveBeenLastCalledWith("/m/A", false)
  })
})

describe("Shuffle in a folder", () => {
  it("is an even one", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("Ay")
    await view.press("Shuffle")
    expect(shuffled).toHaveBeenCalledWith([expect.objectContaining({ title: "Ay" })])
  })
})
