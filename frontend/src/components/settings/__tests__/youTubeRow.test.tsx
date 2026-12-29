import { afterEach, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Addon } from "@/types"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("addEventListener", () => {})
  vi.stubGlobal("removeEventListener", () => {})
})
const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }))

const { useConnections } = await import("../groups/useConnections")
const { useAddonStore } = await import("@/stores/addonStore")

const youtube: Addon = {
  id: "aurora.youtube", name: "YouTube", version: "1", base_url: "builtin:aurora.youtube", enabled: false, fail_count: 0,
  last_ok_at: null, built_in: true, ready: false,
}

function Row() {
  const row = useConnections().find((r) => r.id === "youtube")
  return row ? <div>{row.line}{row.control}<i data-press={!!row.press} /></div> : <p>no row</p>
}

async function open(addons: Addon[]) {
  api.get.mockImplementation(async (path: string) => ({ data: path === "/addons" ? addons : [] }))
  const page = await draw(<Row />)
  await act(async () => void (await new Promise((r) => setTimeout(r))))
  return page
}

afterEach(takeDown)

it("cannot be switched on without yt-dlp, and says where that is from", async () => {
  const page = await open([youtube])
  expect(page.text()).toContain("Aurora can play from YouTube when yt-dlp is installed on this computer.")
  expect(page.all((props) => !!props.href).map((props) => props.href)).toEqual(["https://github.com/yt-dlp/yt-dlp"])
  expect(page.button("Play from YouTube")).toMatchObject({ disabled: true, "aria-checked": false })
  expect(page.all((props) => props["data-press"] === true)).toEqual([])
})

it("is switched on where yt-dlp is, and off where it has gone since", async () => {
  api.patch.mockResolvedValue({})
  const page = await open([{ ...youtube, ready: true }])
  expect(page.all((props) => props["data-press"] === true)).toHaveLength(1)
  await page.press("Play from YouTube")
  expect(api.patch).toHaveBeenCalledWith("/addons/aurora.youtube", { enabled: true })
  await act(async () => useAddonStore.setState({ addons: [{ ...youtube, enabled: true, ready: false }] }))
  expect(page.button("Play from YouTube")).toMatchObject({ disabled: false, "aria-checked": true })
})

it("is not there where the server has no such source, as on a phone", async () => {
  expect((await open([])).text()).toBe("no row")
})
