import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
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

describe("an add-on on the home network", () => {
  const base_url = "http://192.168.1.20:8080"
  beforeEach(() => {
    vi.clearAllMocks()
    useAddonStore.setState({ addons: [] })
  })

  it("is asked about first, and added only with the yes", async () => {
    const question = { address: "192.168.1.20", base_url }
    api.post.mockRejectedValueOnce(Object.assign(new Error("at home"), { body: { code: "at_home", data: question } }))
    expect(await useAddonStore.getState().addAddon("http://shelf.example:8080")).toEqual(question)
    expect(toast.error).not.toHaveBeenCalled()
    expect(useAddonStore.getState().addons).toHaveLength(0)
    expect(api.post.mock.calls[0][1]).toMatchObject({ at_home: false })

    api.post.mockResolvedValue({ data: { ...addon(true), base_url, at_home: true } })
    expect(await useAddonStore.getState().addAddon(base_url, { atHome: true })).toBeNull()
    expect(api.post).toHaveBeenLastCalledWith("/addons", { base_url, at_home: true, key: undefined })
  })

  it("comes back with its yes on Undo", async () => {
    api.delete.mockResolvedValue({})
    api.post.mockResolvedValue({ data: addon(true) })
    useAddonStore.setState({ addons: [{ ...addon(true), base_url, at_home: true } as never] })
    await useAddonStore.getState().removeAddon("tunes")
    toast.mock.calls[0][1].action.onClick()
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/addons", expect.objectContaining({ base_url, at_home: true })))
  })
})

describe("the key for an add-on", () => {
  it("is sent once and only remembered as being there", async () => {
    vi.clearAllMocks()
    useAddonStore.setState({ addons: [addon(true) as never] })
    api.put.mockResolvedValue({})
    const { setKey } = useAddonStore.getState()
    expect(await setKey("tunes", { name: "X-Api-Key", value: "s3cret" })).toBeNull()
    expect(api.put).toHaveBeenCalledWith("/addons/tunes/key", { name: "X-Api-Key", value: "s3cret" })
    expect(useAddonStore.getState().addons[0].has_key).toBe(true)
    expect(JSON.stringify(useAddonStore.getState())).not.toContain("s3cret")
    api.put.mockRejectedValueOnce(new Error("This name cannot be used"))
    expect(await setKey("tunes", { name: "Host", value: "a" })).toBe("This name cannot be used")
    api.delete.mockResolvedValue({})
    await setKey("tunes", null)
    expect(useAddonStore.getState().addons[0].has_key).toBe(false)
  })
})
