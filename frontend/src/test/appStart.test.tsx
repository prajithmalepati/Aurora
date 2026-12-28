import { afterEach, describe, expect, it, vi } from "vitest"
import { draw, act, takeDown } from "./miniDom"
import App from "@/App"
import { useSongStore } from "@/stores/songStore"
import { api } from "@/lib/api"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn().mockResolvedValue({ data: [], meta: { total: 0 } }) } }))

// the app as its search: the page's head types, the rest is not drawn
const nothing = vi.hoisted(() => () => null)
const player = vi.hoisted(() => ({ isPlaying: false, restoreQueueFromServer: () => {} }))
const store = vi.hoisted(() => (state: object) => Object.assign((pick: (s: object) => unknown) => pick(state), { getState: () => state, subscribe: () => () => {} }))
vi.mock("@/components/layout/ViewHeader", () => ({
  ViewHeader: ({ search }: { search?: { onChange: (v: string) => void } }) => (
    <>{["a", ""].map((typed) => <button key={typed} onClick={() => search?.onChange(typed)}>{`type ${typed}`}</button>)}</>
  ),
}))
vi.mock("@/components/layout/AppShell", () => ({ AppShell: ({ children }: { children: { main: React.ReactNode } }) => children.main }))
vi.mock("@/components/ui/ErrorBoundary", () => ({ ErrorBoundary: ({ children }: { children: React.ReactNode }) => children }))
vi.mock("@/components/layout/PageSwap", () => ({ Page: ({ children }: { children: React.ReactNode }) => children }))
vi.mock("@/components/layout/useShownView", () => ({ useShownView: (view: unknown) => ({ shown: view, leaving: false }) }))
vi.mock("@/components/menu/AppMenu", () => ({ AppMenu: nothing }))
vi.mock("@/components/scanner/ScanDialog", () => ({ ScanDialog: nothing }))
vi.mock("@/components/layout/KeyboardShortcutsOverlay", () => ({ KeyboardShortcutsOverlay: nothing }))
vi.mock("@/components/ui/ToastClickDismiss", () => ({ ToastClickDismiss: nothing }))
vi.mock("@/components/layout/Sidebar", () => ({ Sidebar: nothing }))
vi.mock("@/components/layout/PlayerBar", () => ({ PlayerBar: nothing }))
const welcome = vi.hoisted(() => ({ dismissed: true }))
vi.mock("@/components/welcome/WelcomeOverlay", () => ({ WelcomeOverlay: () => "Welcome", dismissWelcome: () => {}, isWelcomeDismissed: () => welcome.dismissed }))
vi.mock("@/components/songs/OnlineResults", () => ({ OnlineResults: nothing }))
vi.mock("@/components/songs/SongTable", () => ({ SongTable: nothing }))
vi.mock("sonner", () => ({ Toaster: nothing }))
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }))
vi.mock("@/lib/updater", () => ({ scheduleStartupUpdateCheck: () => {} }))
vi.mock("@/hooks/useKeyboardShortcuts", () => ({ useKeyboardShortcuts: () => ({ isOverlayOpen: false }) }))
vi.mock("@/hooks/useMediaSession", () => ({ useMediaSession: () => {} }))
vi.mock("@/mix/play", () => ({ playListed: vi.fn() }))
vi.mock("@/stores/playerStore", () => ({ isPlayable: () => true, usePlayerStore: store(player) }))
vi.mock("@/stores/filterStore", () => ({ useFilterStore: store({ query: "" }) }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: store({ fetchPlaylists: () => {}, playlists: [] }) }))
vi.mock("@/stores/tagStore", () => ({ useTagStore: store({ fetchTags: () => {} }) }))
vi.mock("@/stores/addonStore", () => ({ useAddonStore: store({ addons: [], fetchAddons: () => {} }) }))
vi.mock("@/stores/serverStore", () => ({ useServerStore: store({ servers: [], readStale: () => {} }) }))
vi.mock("@/stores/smartPlaylistStore", () => ({ useSmartPlaylistStore: store({ fetchSmartPlaylists: () => {} }) }))
vi.mock("@/stores/settingsStore", () => ({ useSettingsStore: store({ applyZoom: () => {} }) }))
vi.mock("@/stores/importStore", () => ({ useImportStore: store({ folderPath: "" }) }))
vi.mock("@/stores/revealStore", () => ({ useReveal: store({}) }))

const listsAsked = () => vi.mocked(api.get).mock.calls.filter(([path]) => path.startsWith("/songs?")).length
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

afterEach(async () => {
  await takeDown()
  vi.useRealTimers()
})

describe("the list at the start and while typing", () => {
  it("is asked for once, and again only for another search", async () => {
    vi.useFakeTimers()
    useSongStore.setState({ view: { kind: "all-songs" } })
    const app = await draw(<App />)
    await wait(500)
    expect(listsAsked()).toBe(1)
    await app.press("type a")
    await wait(500)
    expect(listsAsked()).toBe(2)
    await app.press("type ")
    await wait(500)
    expect(listsAsked()).toBe(3)
    await app.press("type a")
    await wait(100)
    await app.press("type ")
    await wait(500)
    expect(listsAsked()).toBe(3)
  })
})

describe("the screen while music plays", () => {
  it("may go dark", async () => {
    const request = vi.fn().mockResolvedValue({ release: () => {} })
    vi.stubGlobal("navigator", { wakeLock: { request } })
    player.isPlaying = true
    await draw(<App />)
    expect(request).not.toHaveBeenCalled()
    player.isPlaying = false
  })
})

describe("the first start", () => {
  it("is not what a list that could not be read looks like", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("down"))
    welcome.dismissed = false
    useSongStore.setState({ songs: [], view: { kind: "all-songs" } })
    const app = await draw(<App />)
    await act(async () => {})
    expect(app.text()).not.toContain("Welcome")
    vi.mocked(api.get).mockResolvedValue({ data: [], meta: { total: 0 } })
    await act(() => useSongStore.getState().fetchSongs())
    expect(app.text()).toContain("Welcome")
  })
})
