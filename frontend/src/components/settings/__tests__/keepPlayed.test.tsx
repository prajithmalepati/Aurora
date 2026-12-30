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
vi.mock("@/components/ui/Dropdown", () => ({ Dropdown: ({ value }: { value: string }) => <i data-limit={value} /> }))

const { useKeepPlayed } = await import("../groups/useKeepPlayed")
const { usePlayed } = await import("@/stores/playedStore")
const { useAddonStore } = await import("@/stores/addonStore")

const NAME = "Keep songs after I've played them"
const status = (on: boolean, songs = 0) => ({ on, songs, bytes: songs * 4 * 1024 ** 2, limit: 10 * 1024 ** 3, here: {} })
function Row() {
  const [row] = useKeepPlayed()
  return row ? <div>{row.line}{row.control}</div> : <p>no row</p>
}

afterEach(takeDown)

it("says before it is switched off that the kept songs go", async () => {
  useAddonStore.setState({ addons: [{ id: "aurora.youtube", built_in: true, enabled: true } as Addon] })
  usePlayed.setState({ status: status(false) })
  const page = await draw(<Row />)
  expect(page.button(NAME)).toMatchObject({ "aria-checked": false })
  expect(page.all((props) => !!props["data-limit"])).toHaveLength(0)
  api.put.mockResolvedValue({ data: status(true) })
  await page.press(NAME)
  expect(api.put).toHaveBeenCalledWith("/kept/played", { on: true })
  expect(page.text()).toContain("Nothing is kept yet.")
  await act(async () => usePlayed.setState({ status: status(true, 34) }))
  expect(page.text()).toContain("34 songs, 0.1 GB.")
  expect(page.text()).toContain("Switching this off removes them from this computer.")
  expect(page.all((props) => props["data-limit"] === "10")).toHaveLength(1)
})

it("tells when it could not be changed", async () => {
  usePlayed.setState({ status: status(true, 1) })
  api.put.mockRejectedValue(new Error("Some kept songs could not be removed"))
  api.get.mockResolvedValue({ data: status(false, 1) })
  const page = await draw(<Row />)
  await page.press(NAME)
  expect(toast.error).toHaveBeenCalledWith("Some kept songs could not be removed")
})
