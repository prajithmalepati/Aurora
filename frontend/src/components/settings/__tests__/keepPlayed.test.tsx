import { afterEach, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Addon } from "@/types"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal("window", globalThis)
})
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u }))
const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock("@/lib/toast", () => ({ toast }))
const open = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }))
vi.mock("@/components/ui/Dropdown", () => ({ Dropdown: ({ value }: { value: string }) => <i data-limit={value} /> }))

const { useKeepPlayed } = await import("../groups/useKeepPlayed")
const { usePlayed } = await import("@/stores/playedStore")
const { useAddonStore } = await import("@/stores/addonStore")

const NAME = "Save songs I've played"
const status = (on: boolean, songs = 0) => ({ on, songs, bytes: songs * 4 * 1024 ** 2, limit: 10 * 1024 ** 3, full: false, here: [], folder: "D:\\Music\\Aurora kept songs", reachable: true })
function Row() {
  const rows = useKeepPlayed()
  return rows.length ? <>{rows.map((row) => <div key={row.id}>{row.line}{row.control}</div>)}</> : <p>no row</p>
}

afterEach(takeDown)

it("says that the files stay, and when there is no room for more", async () => {
  useAddonStore.setState({ addons: [{ id: "aurora.youtube", built_in: true, enabled: true } as Addon] })
  usePlayed.setState({ status: status(false) })
  const page = await draw(<Row />)
  expect(page.button(NAME)).toMatchObject({ "aria-checked": false })
  expect(page.all((props) => !!props["data-limit"])).toHaveLength(0)
  api.put.mockResolvedValue({ data: status(true) })
  await page.press(NAME)
  expect(api.put).toHaveBeenCalledWith("/kept/played", { on: true })
  expect(page.text()).toContain("Nothing is saved yet.")
  await act(async () => usePlayed.setState({ status: status(true, 34) }))
  expect(page.text()).toContain("34 songs, 0.1 GB.")
  expect(page.text()).toContain("They stay on this computer when you switch this off.")
  await act(async () => usePlayed.setState({ status: { ...status(true, 34), full: true } }))
  expect(page.text()).toContain("The space is full: no more are saved until you allow more.")
  expect(page.all((props) => props["data-limit"] === "10")).toHaveLength(1)
})

it("says where the songs are, moves them to another folder, and says when it is away", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {})
  usePlayed.setState({ status: status(true, 2) })
  const page = await draw(<Row />)
  expect(page.text()).toContain("D:\\Music\\Aurora kept songs")
  open.mockResolvedValueOnce(null)
  await page.press("Change")
  expect(api.put).not.toHaveBeenCalledWith("/kept/played/place", expect.anything())
  open.mockResolvedValueOnce("E:\\")
  api.put.mockResolvedValue({ data: { ...status(true, 2), folder: "E:\\Aurora kept songs", reachable: false } })
  await page.press("Change")
  expect(api.put).toHaveBeenCalledWith("/kept/played/place", { path: "E:\\" })
  expect(page.text()).toContain("E:\\Aurora kept songs cannot be reached.")
})

it("tells when it could not be changed", async () => {
  usePlayed.setState({ status: status(true, 1) })
  api.put.mockRejectedValue(new Error("This could not be saved"))
  api.get.mockResolvedValue({ data: status(false, 1) })
  const page = await draw(<Row />)
  await page.press(NAME)
  expect(toast.error).toHaveBeenCalledWith("This could not be saved")
})
