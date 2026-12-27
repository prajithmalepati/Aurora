import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  vi.stubGlobal("window", globalThis)
})
const h = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api: h }))

const { useProxyStore } = await import("@/stores/proxyStore")
const { useProxy } = await import("../groups/useProxy")
const { SettingRow } = await import("../SettingRow")

const none = { address: null, signs_in: false, unreadable: false, works: null }
const Row = () => <SettingRow setting={useProxy()} />
/** A render on the server reads the state a store began with. */
const shown = (state: object) => {
  Object.assign(useProxyStore.getInitialState(), none, state)
  return renderToStaticMarkup(<Row />)
}

beforeEach(() => {
  vi.clearAllMocks()
  useProxyStore.setState(none)
})

describe("the proxy in Settings", () => {
  it("says what it does, and has nothing to remove before there is one", () => {
    const html = shown(none)
    expect(html).toContain("They see its address, not yours.")
    expect(html).toContain("Set up")
    expect(html).not.toContain("Remove")
  })

  it("says plainly whether it works", () => {
    const set = { ...none, address: "socks5://127.0.0.1:9050", signs_in: true }
    expect(shown(set)).toContain("socks5://127.0.0.1:9050, with a user name")
    expect(shown(set)).not.toContain("It works.")
    expect(shown({ ...set, works: true })).toContain("It works.")
    expect(shown({ ...set, works: false })).toContain("Until it does, nothing goes online.")
    expect(shown({ ...none, unreadable: true })).toContain("cannot read secrets.json")
  })

  it("keeps no password in the window", async () => {
    h.put.mockResolvedValue({ data: { address: "http://nas:1", signs_in: true, unreadable: false, works: false } })
    await useProxyStore.getState().save({ address: "http://nas:1", username: "me", password: "pw" })
    expect(h.put).toHaveBeenCalledWith("/proxy", { address: "http://nas:1", username: "me", password: "pw" })
    expect(useProxyStore.getState()).toMatchObject({ address: "http://nas:1", works: false })
    expect(JSON.stringify(useProxyStore.getState())).not.toContain("pw")
    h.put.mockResolvedValue({ data: none })
    await useProxyStore.getState().save(null)
    expect(h.put).toHaveBeenLastCalledWith("/proxy", { address: null })
    expect(useProxyStore.getState().address).toBeNull()
  })
})
