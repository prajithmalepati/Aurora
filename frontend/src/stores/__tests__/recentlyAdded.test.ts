import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSongStore } from "../songStore"
import { api } from "@/lib/api"

vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }))
vi.mock("@/stores/tagStore", () => ({ useTagStore: { getState: () => ({}) } }))
vi.mock("@/stores/filterStore", () => ({ useFilterStore: { getState: () => ({ query: "" }) } }))
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: { getState: () => ({}) } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const store = () => useSongStore.getState()
/** what the last list asked for said */
const asked = () => Object.fromEntries(new URL(vi.mocked(api.get).mock.lastCall![0], "http://here").searchParams)

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockResolvedValue({ data: [], meta: { total: 0 } } as never)
  useSongStore.setState({
    view: { kind: "all-songs" }, sortField: "artist", sortOrder: "desc", sourceFilter: "offline", asked: null,
    lastSearch: undefined, lastSourceFilter: "offline", loading: false,
  })
})

describe("Recently Added", () => {
  it("shows every source", () => {
    store().setView({ kind: "recently-added" })
    expect(asked()).toMatchObject({ sort: "created_at", order: "desc" })
    expect(asked().source).toBeUndefined()
  })

  it("leaves All Songs as it was found, also by way of other pages", () => {
    store().setView({ kind: "recently-added" })
    store().setView({ kind: "history" })
    store().setView({ kind: "recently-added" })
    store().setView({ kind: "albums" })
    store().setView({ kind: "all-songs" })
    expect(asked()).toMatchObject({ sort: "artist", order: "desc", source: "offline" })
    expect(store()).toMatchObject({ sortField: "artist", sortOrder: "desc", sourceFilter: "offline" })
    // and only once
    store().setView({ kind: "albums" })
    vi.mocked(api.get).mockClear()
    store().setView({ kind: "all-songs" })
    expect(api.get).not.toHaveBeenCalled()
  })

  it("does not read All Songs again when nothing about it was different", () => {
    useSongStore.setState({ sortField: "created_at", sortOrder: "desc", sourceFilter: null, lastSourceFilter: undefined })
    store().setView({ kind: "recently-added" })
    store().setView({ kind: "all-songs" })
    expect(api.get).not.toHaveBeenCalled()
  })
})
