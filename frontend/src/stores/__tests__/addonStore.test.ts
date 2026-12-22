import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock("@/lib/api", () => ({ api }))
vi.mock("@/lib/toast", () => ({ toast }))

import { useAddonStore } from "../addonStore"

const addon = (enabled: boolean) => ({ id: "tunes", name: "Tunes", version: "1", base_url: "http://tunes.example", enabled, fail_count: 0 })

describe("Undo of a removed add-on", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // the server adds every add-on switched on
    api.post.mockResolvedValue({ data: addon(true) })
    api.patch.mockResolvedValue({})
    api.delete.mockResolvedValue({})
  })

  const removeAndUndo = async (enabled: boolean) => {
    useAddonStore.setState({ addons: [addon(enabled) as never] })
    await useAddonStore.getState().removeAddon("tunes")
    toast.mock.calls[0][1].action.onClick()
    await vi.waitFor(() => expect(useAddonStore.getState().addons).toHaveLength(1))
    await new Promise((r) => setTimeout(r))
    return useAddonStore.getState().addons[0].enabled
  }

  it("brings one that was off back switched off", async () => {
    expect(await removeAndUndo(false)).toBe(false)
  })

  it("brings one that was on back switched on", async () => {
    expect(await removeAndUndo(true)).toBe(true)
    expect(api.patch).not.toHaveBeenCalled()
  })
})
