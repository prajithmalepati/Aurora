import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Found } from "@/lib/moveIn"
import { SettingRow } from "../SettingRow"
import { useMoveIn } from "../useMoveIn"

const h = vi.hoisted(() => ({
  look: vi.fn(),
  bringInLists: vi.fn(async () => {}),
}))
vi.mock("@/lib/moveIn", async (real) => ({ ...(await real<object>()), lookAtLink: h.look, bringInLists: h.bringInLists }))
vi.mock("@/lib/api", () => ({ api: {} }))
vi.mock("@/lib/toast", () => ({ toast: vi.fn() }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: {} }))
vi.mock("@/components/menu/menuProps", () => ({ menuProps: () => ({}) }))
vi.mock("@/components/ui/dialog", () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return { Dialog: Plain, DialogContent: Plain, DialogDescription: Plain, DialogFooter: Plain, DialogHeader: Plain, DialogTitle: Plain }
})

function Page() {
  const { settings, dialogs } = useMoveIn()
  return <>{settings.map((s) => <SettingRow key={s.id} setting={s} />)}{dialogs}</>
}

const song = { title: "Low Tide", artist: "Mira Vale", album: null, duration: 235, isrc: null }
const list = { name: "Night <b>drive</b>", songs: [song, song], here: 1, name_taken: false, cut: null }

/** Pastes a link and looks at it. */
async function paste() {
  const view = await draw(<Page />)
  await view.press("Paste a link")
  vi.stubGlobal("FormData", class { get() { return " https://open.spotify.com/playlist/abc " } })
  const form = view.all((_, el) => el.tagName === "FORM")[0]
  await act(async () => (form.onSubmit as (e: unknown) => void)({ preventDefault() {}, currentTarget: null }))
  return view
}

beforeEach(() => vi.clearAllMocks())
afterEach(async () => {
  await takeDown()
  vi.unstubAllGlobals()
})

it("shows what the link holds before anything is made, then one button makes it", async () => {
  h.look.mockResolvedValue({ service: "Spotify", lists: [{ ...list, name_taken: true, cut: { first: 100, of: null } }] } satisfies Found)
  const view = await paste()
  expect(h.look).toHaveBeenCalledExactlyOnceWith("https://open.spotify.com/playlist/abc")
  expect(view.text()).toContain("Night <b>drive</b>")
  expect(view.text()).toContain("2 songs, 1 in your library")
  expect(view.text()).toContain("Spotify shows only the first 100 songs of a list")
  expect(view.text()).toContain("You have a playlist with this name")
  expect(h.bringInLists).not.toHaveBeenCalled()
  await view.press("Bring in this playlist")
  expect(h.bringInLists).toHaveBeenCalledOnce()
  expect(view.button("Bring in this playlist")).toBeUndefined()
})

it("says under the link why it did not work, and keeps the link", async () => {
  h.look.mockRejectedValue(new Error("Spotify shows no playlist at this link."))
  const view = await paste()
  expect(view.text()).toContain("Spotify shows no playlist at this link.")
  expect(view.all((_, el) => el.tagName === "FORM")).toHaveLength(1)
})

it("brings in only the ticked ones of many", async () => {
  const lists = [list, { ...list, name: "B" }, { ...list, name: "B" }]
  h.look.mockResolvedValue({ service: "Spotify", lists } satisfies Found)
  const view = await paste()
  const flip = (at: number) => act(async () => (view.all((props) => props.type === "checkbox")[at].onChange as () => void)())
  // the first box is for all of them
  await flip(0)
  expect(view.text()).toContain("Nothing ticked")
  await flip(0)
  await flip(2)
  await view.press("Bring in 2 playlists")
  expect((h.bringInLists.mock.calls as unknown[][])[0][0]).toEqual([lists[0], lists[2]])
})
