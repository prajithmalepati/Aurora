import { afterEach, describe, expect, it, vi } from "vitest"
import { draw, takeDown } from "@/test/miniDom"
import { ViewHeader } from "../ViewHeader"
import type { Song } from "@/types"

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
vi.mock("@/night/appStage", () => ({ stage: { expect: () => {} } }))
vi.mock("@/components/shelf/AlbumShelf", () => ({ AlbumShelf: () => null }))
vi.mock("@/components/shelf/CoverShelf", () => ({ CoverShelf: ({ songs }: { songs: Song[] }) => <i>{`covers of ${songs.map((s) => s.title).join()}`}</i> }))
vi.mock("@/components/shelf/useShelfShown", () => ({ useShelfShown: (covers?: unknown[]) => !!covers?.length }))

afterEach(takeDown)

const listOf = (...titles: string[]) => titles.map((title, id) => ({ id, title }) as Song)
const head = (songs: Song[], value: string, pending = false) => (
  <ViewHeader title="All" shelf={{ songs, onPlay: () => {} }} pending={pending} search={{ value, onChange: () => {}, placeholder: "Search" }} />
)

describe("the covers above a list with a search", () => {
  it("stay while what is typed finds nothing, and until the whole list is back", async () => {
    const none: Song[] = []
    const page = await draw(head(listOf("a", "b"), ""))
    await page.again(head(listOf("b"), "b"))
    await page.again(head(none, "bq"))
    expect(page.text()).toContain("covers of b")
    // the field is empty again, the answer still on its way
    await page.again(head(none, ""))
    expect(page.text()).toContain("covers of b")
    await page.again(head(none, "", true))
    expect(page.text()).toContain("covers of b")
    await page.again(head(listOf("a", "b"), ""))
    expect(page.text()).toContain("covers of a,b")
  })

  it("go when the list is empty without a search", async () => {
    const page = await draw(head(listOf("a"), ""))
    await page.again(head([], ""))
    expect(page.text()).not.toContain("covers of")
    await page.again(head(listOf("a"), "a"))
    await page.again(head([], "aq"))
    await page.again(head([], ""))
    expect(page.text()).not.toContain("covers of")
  })

  it("do not come for a search on a page that never had songs", async () => {
    const page = await draw(head([], ""))
    await page.again(head([], "a"))
    expect(page.text()).not.toContain("covers of")
  })
})
