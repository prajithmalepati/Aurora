import { afterEach, describe, expect, it, vi } from "vitest"
import { draw, takeDown } from "@/test/miniDom"
import { ViewHeader } from "../ViewHeader"
import { SongTable } from "@/components/songs/SongTable"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))

vi.mock("@/night/appStage", () => ({ stage: { expect: () => {} } }))
vi.mock("@/components/shelf/AlbumShelf", () => ({ AlbumShelf: () => null }))
vi.mock("@/components/shelf/CoverShelf", () => ({ CoverShelf: () => null }))
vi.mock("@/components/shelf/useShelfShown", () => ({ useShelfShown: () => false }))
vi.mock("@/components/songs/SongRow", () => ({ SongRow: () => <tr /> }))
vi.mock("@/lib/listWindow", () => ({ useListWindow: () => ({ items: [], before: 0, after: 0, virtualizer: {} }) }))
vi.mock("@/components/songs/useListWidth", () => ({ useListWidth: () => [() => {}, null] }))
vi.mock("@/components/songs/useShownRow", () => ({ useShownRow: () => {} }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(takeDown)

const songs = [1, 2, 3].map((id) => ({ id, title: `Song ${id}`, tags: [], playlists: [] }) as unknown as Song)
const names = (page: Awaited<ReturnType<typeof draw>>) =>
  page.all((props, el) => el.tagName === "BUTTON" && props.disabled !== true).map((props) => props["aria-label"] ?? props.title)

/** The head's place for the tools, as the page would find it. */
function withPlace() {
  interface Seen { childNodes: Seen[]; getAttribute?: (name: string) => string | null }
  let root: Seen | null = null
  const find = (at: Seen): Seen | null =>
    at.getAttribute?.("data-head-tools") != null ? at : at.childNodes.map(find).find(Boolean) ?? null
  vi.spyOn(document, "querySelector").mockImplementation(() => root && (find(root) as unknown as Element))
  return (element: unknown) => {
    root = element as Seen | null
  }
}

describe("the head of a page", () => {
  it("begins with Play and Shuffle, and holds the list's tools between them and More", async () => {
    const place = withPlace()
    const page = await draw(
      <>
        <div ref={place}>
          <ViewHeader title="A list" onPlay={() => {}} onShuffle={() => {}} menu={() => ({}) as never} />
        </div>
        <SongTable songs={songs} disableInfiniteScroll />
      </>,
    )
    expect(names(page).slice(0, 6)).toEqual(["Play", "Shuffle", expect.stringMatching(/^Sort: /), "Columns", "Select", "More"])
    await page.press("Select")
    expect(names(page).slice(0, 4)).toEqual(["Play", "Shuffle", "Done", "More"])
  })

  it("leaves the tools to a list that has a line of its own", async () => {
    const place = withPlace()
    const page = await draw(
      <>
        <div ref={place}>
          <ViewHeader title="A folder" onPlay={() => {}} menu={() => ({}) as never} />
        </div>
        <SongTable songs={songs} disableInfiniteScroll tools={<button title="Own">own</button>} />
      </>,
    )
    expect(names(page).slice(0, 5)).toEqual(["Play", "More", "Own", expect.stringMatching(/^Sort: /), "Columns"])
  })

  it("keeps the place of Play while the songs are on their way", async () => {
    const page = await draw(<ViewHeader title="A list" pending />)
    expect(page.all((props) => props["aria-label"] === "Play")[0]).toMatchObject({ disabled: true })
    await page.again(<ViewHeader title="A list" />)
    expect(page.button("Play")).toBeUndefined()
  })
})
