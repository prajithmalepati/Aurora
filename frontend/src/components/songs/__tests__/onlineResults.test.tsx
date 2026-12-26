/** Runs the component with a minimal stand-in for React's hooks; no document is needed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  type Effect = { deps?: unknown[]; cleanup?: void | (() => void) }
  return { states: [] as unknown[], effects: [] as Effect[], state: 0, effect: 0 }
})
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  useState: (initial: unknown) => {
    const i = h.state++
    if (!(i in h.states)) h.states[i] = typeof initial === "function" ? initial() : initial
    return [h.states[i], (next: unknown) => void (h.states[i] = typeof next === "function" ? next(h.states[i]) : next)]
  },
  useRef: (initial: unknown) => (h.states[h.state++] ??= { current: initial }),
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = h.effect++
    const prev = h.effects[i]
    if (prev && deps && deps.every((d, n) => Object.is(d, prev.deps?.[n]))) return
    if (prev?.cleanup) prev.cleanup()
    h.effects[i] = { deps, cleanup: fn() }
  },
}))
vi.mock("zustand", async () => {
  const { createStore } = await import("zustand/vanilla")
  return {
    create: (init: never) => {
      const store = createStore(init)
      return Object.assign((select: (s: unknown) => unknown) => select(store.getState()), store)
    },
  }
})
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))

import { useAddonStore } from "@/stores/addonStore"
import { OnlineResults } from "../OnlineResults"

const addon = (id: string, enabled = true) => ({ id, name: id, version: "1", base_url: `http://${id}.example`, enabled, fail_count: 0, last_ok_at: null })
const track = (id: string) => ({ id, title: `Song ${id}`, artist: "A" })

type Row = { track: { id: string }; isSaved: boolean; isPending: boolean; onSave: (addonId: string, track: unknown) => Promise<void> }
const rowsIn = (node: unknown): Row[] => {
  if (Array.isArray(node)) return node.flatMap(rowsIn)
  const props = (node as { props?: { onSave?: unknown; children?: unknown } } | null)?.props
  if (!props) return []
  return props.onSave ? [props as unknown as Row] : rowsIn(props.children)
}
const draw = (searchQuery: string, source: string | null) => {
  h.state = h.effect = 0
  return rowsIn(OnlineResults({ searchQuery, source }))
}
const asked = () => api.get.mock.calls.map(([path]) => path as string).filter((p) => p.startsWith("/addons/"))
/** Answers to come, in the order they were asked for. */
let answers: ((tracks: unknown[]) => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  h.states = []
  h.effects = []
  answers = []
  api.get.mockImplementation((path: string) =>
    path.startsWith("/addons/")
      ? new Promise((done) => answers.push((tracks) => done({ data: { tracks } })))
      : Promise.resolve({ data: [], meta: { total: 0 } }))
  useAddonStore.setState({ addons: [addon("one"), addon("two"), addon("off", false)], searchResults: {} })
})
afterEach(() => void vi.useRealTimers())

describe("which add-ons are asked", () => {
  it.each([
    [null, ["one", "two"]],
    ["addon:two", ["two"]],
    ["addon:off", []],
    ["offline", []],
    ["server:1", []],
  ])("source %s", async (source, ids) => {
    draw("boats", source)
    await vi.advanceTimersByTimeAsync(500)
    expect(asked()).toEqual(ids.map((id) => `/addons/${id}/search?q=boats&limit=20`))
  })

  it("asks nobody once Offline is chosen while the search waits", async () => {
    draw("boats", null)
    await vi.advanceTimersByTimeAsync(200)
    draw("boats", "offline")
    await vi.advanceTimersByTimeAsync(500)
    expect(asked()).toEqual([])
  })

  it("asks again when another add-on takes the place of one", async () => {
    draw("boats", "addon:one")
    await vi.advanceTimersByTimeAsync(500)
    draw("boats", "addon:two")
    await vi.advanceTimersByTimeAsync(500)
    expect(asked()).toHaveLength(2)
  })
})

describe("late answers", () => {
  const shown = () => Object.values(useAddonStore.getState().searchResults).flatMap((r) => r.tracks.map((t) => t.id))

  it("of the same words for other add-ons are dropped", async () => {
    draw("boats", "addon:one")
    await vi.advanceTimersByTimeAsync(500)
    draw("boats", "addon:two")
    await vi.advanceTimersByTimeAsync(500)
    answers[1]([track("new")])
    await vi.advanceTimersByTimeAsync(0)
    answers[0]([track("old")])
    await vi.advanceTimersByTimeAsync(0)
    expect(shown()).toEqual(["new"])
    expect(Object.keys(useAddonStore.getState().searchResults)).toEqual(["two"])
  })

  it("are dropped as soon as the words change, before the next search begins", async () => {
    draw("boats", null)
    await vi.advanceTimersByTimeAsync(500)
    draw("boats go", null)
    answers[0]([track("old")])
    await vi.advanceTimersByTimeAsync(0)
    expect(shown()).toEqual([])
  })

  it("are dropped after Offline is chosen", async () => {
    draw("boats", null)
    await vi.advanceTimersByTimeAsync(500)
    draw("boats", "offline")
    answers[0]([track("old")])
    await vi.advanceTimersByTimeAsync(0)
    expect(useAddonStore.getState().searchResults).toEqual({})
  })
})
