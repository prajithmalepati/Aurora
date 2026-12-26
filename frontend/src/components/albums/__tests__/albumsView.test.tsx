import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { act, draw, takeDown, type Drawn } from "@/test/miniDom"
import type { WallOf } from "@/components/wall/useCoverWall"
import { useMenu } from "@/components/menu/store"
import type { AlbumInfo } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
const albums = ["Ballades", "Carmen", "Danses"].map((album_name, i) => ({ album_name, album_artist: "ZYX"[i], song_count: 1 }) as AlbumInfo)
vi.mock("@/lib/api", () => ({ api: { get: vi.fn(async () => ({ data: albums })) } }))
const playAlbums = vi.hoisted(() => vi.fn())
vi.mock("@/mix/play", () => ({ playAlbums, newLoad: vi.fn() }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/night/appStage", () => ({ stage: { expect: () => {} } }))
// the wall is its head, and a button for every cover
vi.mock("@/components/wall/CoverWall", () => ({
  CoverWall: ({ wall, header, onPress, label }: { wall: WallOf | null; header: ReactNode; onPress: (at: number) => void; label: (at: number) => { name: string } }) => (
    <div data-by={wall?.by}>
      {header}
      {wall?.ids.map((id, at) => <button key={id} onClick={() => onPress(at)}>{label(at).name}</button>)}
    </div>
  ),
}))
vi.mock("../AlbumPage", () => ({
  AlbumPage: ({ albums, at, onBack }: { albums: AlbumInfo[]; at: number; onBack: () => void }) => (
    <button onClick={onBack} title="back">{`${albums.map((a) => a.album_name).join()} at ${at}`}</button>
  ),
}))

const { AlbumsView } = await import("../AlbumsView")
const field = (page: Drawn) => page.all((props) => props.type === "search")[0]
const type = (page: Drawn, value: string) => act(async () => (field(page).onChange as (e: unknown) => void)({ target: { value } }))
const names = (list: AlbumInfo[]) => list.map((a) => a.album_name).join()

beforeEach(() => void playAlbums.mockClear())
afterEach(async () => {
  await takeDown()
})

describe("the wall of albums", () => {
  it("shows and plays what the search finds, and keeps it while an album is open", async () => {
    const page = await draw(<AlbumsView />)
    expect(page.text()).toContain("3 albums")
    await type(page, "a")
    await type(page, "da")
    expect(page.text()).toContain("1 album")
    await type(page, "an")
    await page.press("Play")
    expect(names(playAlbums.mock.lastCall![0])).toBe("Danses")
    await type(page, "e")
    await page.press("Shuffle albums")
    expect([names(playAlbums.mock.lastCall![0]), playAlbums.mock.lastCall![1]]).toEqual(["Ballades,Carmen,Danses", { shuffle: true }])
    await type(page, "s")
    await page.press("Danses")
    // its neighbors are the ones on the wall
    expect(page.text()).toBe("Ballades,Danses at 1")
    await page.press("Ballades,Danses at 1")
    expect(field(page).value).toBe("s")
    await type(page, "")
  })

  it("opens an album the search hides among all of them", async () => {
    const page = await draw(<AlbumsView />)
    await type(page, "ballades")
    await act(async () => useMenu.setState({ visit: { album: "Carmen" } }))
    expect(page.text()).toBe("Ballades,Carmen,Danses at 1")
    await page.press("Ballades,Carmen,Danses at 1")
    await type(page, "")
  })

  it("says when nothing matches, with Play still in its place", async () => {
    const page = await draw(<AlbumsView />)
    await type(page, "qq")
    expect(page.text()).toContain("Nothing matches “qq”.")
    expect(page.button("Play")).toMatchObject({ disabled: true })
    await page.press("Clear search")
    expect(page.text()).toContain("3 albums")
  })
})
