import { beforeEach, expect, it, vi } from "vitest"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
const h = vi.hoisted(() => ({ downloadAndInstall: vi.fn(), error: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => ({ version: "9.0.0" }) }))
vi.mock("@tauri-apps/plugin-updater", () => ({
  Update: class {
    version = "9.0.0"
    downloadAndInstall = h.downloadAndInstall
  },
}))
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { error: h.error }) }))

const { checkForUpdates } = await import("../updater")
const { useUpdateStore } = await import("@/stores/updateStore")
const state = () => useUpdateStore.getState()

beforeEach(async () => {
  vi.clearAllMocks()
  useUpdateStore.setState({ status: "idle" })
  await checkForUpdates(true)
})

it("a download that breaks off can be tried again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  h.downloadAndInstall.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined)
  await state().install!()
  expect(state()).toMatchObject({ status: "available", availableVersion: "9.0.0" })
  expect(h.error).toHaveBeenCalledOnce()
  await state().install!()
  expect(state().status).toBe("installed")
})

it("an update offered in two places is installed once", async () => {
  let done = () => {}
  h.downloadAndInstall.mockReturnValue(new Promise<void>((resolve) => (done = resolve)))
  const install = state().install!
  const first = install()
  await install()
  done()
  await first
  await install()
  expect(h.downloadAndInstall).toHaveBeenCalledOnce()
})
