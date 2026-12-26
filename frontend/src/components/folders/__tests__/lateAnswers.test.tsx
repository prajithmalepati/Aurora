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
const reveal = vi.hoisted((): { tell: (now: { reveal: object }) => void } => ({ tell: () => {} }))
vi.mock("@/stores/revealStore", () => ({
  useReveal: {
    subscribe: (told: typeof reveal.tell) => {
      reveal.tell = told
      return () => {}
    },
  },
}))
vi.mock("@/stores/importStore", () => ({ useImportStore: { getState: () => ({}) } }))
vi.mock("@/components/menu/MoreButton", () => ({ MoreButton: () => null }))
vi.mock("@/components/menu/menuProps", () => ({ menuProps: () => ({}) }))
const folderTarget = vi.hoisted(() => vi.fn())
vi.mock("@/components/menu/targets", () => ({ ALL_SONGS: "100000", folderTarget }))
// the head is its words and Play, the list its titles
vi.mock("@/components/layout/ViewHeader", () => ({
  ViewHeader: ({ title, count, pending, onPlay, onShuffle, menu, search, shelf }: Record<"onPlay" | "onShuffle" | "menu", () => void> & {
    title: string; count?: string; pending?: boolean; search?: { value: string; onChange: (value: string) => void }; shelf: { songs: unknown[] }
  }) => (
    <header data-covers={shelf.songs}>
      {`[${title}${pending ? " pending" : ""}]`}
      <i>{count}</i>
      {search && <input value={search.value} onChange={(e) => search.onChange(e.target.value)} />}
      {onShuffle && <button onClick={onShuffle}>Shuffle</button>}
      {onPlay && <button onClick={onPlay}>Play</button>}
      {menu && <button onClick={menu}>More</button>}
    </header>
  ),
}))
vi.mock("@/components/songs/SongTable", () => ({
  SongTable: ({ songs, nothing, onNothing }: { songs: { title: string }[]; nothing: { kind: string }; onNothing: () => void }) => (
    <div>
      {`(${songs.map((s) => s.title).join(",")})`}
      {!songs.length && <button onClick={onNothing}>{nothing.kind}</button>}
    </div>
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

  it("shows what the switch for subfolders says now", async () => {
    const view = await draw(<FoldersView />)
    await view.press("Songs of subfolders too")
    await view.press("Songs of subfolders too")
    await view.press("Songs of subfolders too")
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
    await view.press("Songs of subfolders too")
    await waiting[2].answer("without")
    await waiting[1].answer("with")
    expect(view.text()).toContain("(without)")
  })
})

describe("the page's own menu", () => {
  it("is about the songs the switch shows", async () => {
    const view = await draw(<FoldersView />)
    await view.press("Songs of subfolders too")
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

describe("the search in a folder", () => {
  const type = (view: Awaited<ReturnType<typeof draw>>, value: string) =>
    act(async () => (view.all((_, el) => el.tagName === "INPUT")[0].onChange as (e: unknown) => void)({ target: { value } }))
  const typed = (view: Awaited<ReturnType<typeof draw>>) => view.all((_, el) => el.tagName === "INPUT")[0].value
  const covers = (view: Awaited<ReturnType<typeof draw>>) => view.all((_, el) => el.tagName === "HEADER")[0]["data-covers"]

  it("narrows the list, and Play and Shuffle play what is shown", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer(["Ay", "Bee", "Béla"])
    await type(view, "be")
    expect(view.text()).toContain("(Bee,Béla)")
    expect(view.text()).toContain("2 songs")
    await view.press("Play")
    expect(playSong.mock.calls[0][1].map((s: { title: string }) => s.title)).toEqual(["Bee", "Béla"])
    await view.press("Shuffle")
    expect(playSong.mock.calls[1][1].map((s: { title: string }) => s.title)).toEqual(["Béla", "Bee"])
  })

  it("plays what it finds in the whole folder, also when only the first songs are here", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("Ay", 3)
    await type(view, "b")
    await view.press("Play")
    await waiting[1].answer(["Ay", "Bee", "Bob"])
    expect(playSong.mock.calls[0][1].map((s: { title: string }) => s.title)).toEqual(["Bee", "Bob"])
  })

  it("says when nothing matches, and gives the whole folder back", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("Ay")
    const all = covers(view)
    await type(view, "q")
    expect(view.button("Play")).toBeUndefined()
    await view.press("search")
    expect(view.text()).toContain("(Ay)")
    // the same array: the covers above do not begin again
    expect(covers(view)).toBe(all)
  })

  it("goes when another folder is opened, and for a song that is to be shown", async () => {
    const view = await draw(<FoldersView />)
    await waiting[0].answer("Ay")
    await type(view, "a")
    await open(view, "B")
    expect(typed(view)).toBe("")
    await type(view, "b")
    await act(async () => reveal.tell({ reveal: {} }))
    expect(typed(view)).toBe("")
  })
})

describe("the tree", () => {
  it("marks the folder that is shown", async () => {
    const view = await draw(<FoldersView />)
    await open(view, "B")
    expect(view.all((props) => !!props["aria-current"]).map((props) => props.title)).toEqual(["/m/B"])
  })
})
