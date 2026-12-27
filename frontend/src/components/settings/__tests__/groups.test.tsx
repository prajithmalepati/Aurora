import { beforeAll, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import type { Setting } from "../setting"

const openUrl = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }))

beforeAll(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  vi.stubGlobal("window", globalThis)
})

/** The rows a group's hook gives, read through one render. */
async function rows(load: () => Promise<() => Setting[]>): Promise<Setting[]> {
  const use = await load()
  let got: Setting[] = []
  renderToStaticMarkup(<Probe />)
  function Probe() {
    got = use()
    return null
  }
  return got
}

describe("the groups of Settings", () => {
  it("are five", async () => {
    const { GROUPS } = await import("@/stores/settingsPageStore")
    expect(GROUPS.map((g) => g.name)).toEqual(["Music folders", "Playback", "Look and motion", "Connections", "App"])
  })

  it("keep the lyrics lookup under Connections, found by “lyrics” and by “words”", async () => {
    const lyrics = await rows(async () => (await import("../groups/useLyrics")).useLyrics)
    expect(lyrics).toMatchObject([
      { group: "connections", section: "Lyrics", name: "Look up lyrics online" },
      { group: "connections", section: "Lyrics", name: "Look up lyrics at" },
      { group: "connections", section: "Lyrics", name: "Show pronunciation" },
      { group: "connections", section: "Lyrics", name: "Show translation" },
    ])
    const { findSettings } = await import("../setting")
    for (const word of ["lyrics", "words"]) expect(findSettings(lyrics, word, () => "Connections")).toHaveLength(4)
  })

  it("keep assistants off until asked, under Connections, found by “mcp”", async () => {
    const assistants = await rows(async () => (await import("../groups/useAssistants")).useAssistants)
    expect(assistants).toMatchObject([{ group: "connections", section: "Assistants", name: "Let an assistant control Aurora" }])
    expect(assistants[0].below).toBeUndefined()
    const { findSettings } = await import("../setting")
    expect(findSettings(assistants, "mcp", () => "Connections")).toHaveLength(1)
    const { config } = await import("@/lib/assistantConfig")
    expect(JSON.parse(config({ command: "/opt/aurora", args: ["mcp"] }))).toEqual({
      mcpServers: { aurora: { command: "/opt/aurora", args: ["mcp"] } },
    })
  })

  it("keep other programs out until asked, beside the assistants", async () => {
    const tools = await rows(async () => (await import("../groups/useTools")).useTools)
    expect(tools).toMatchObject([
      { group: "connections", section: "Other programs", name: "Let other programs on this computer ask Aurora to look for new songs" },
    ])
    expect(tools[0].below).toBeUndefined()
    expect(tools[0].reset).toBeUndefined()
  })

  it("offer a music server of one's own, found by “navidrome”", async () => {
    const server = await rows(async () => (await import("../groups/useMusicServer")).useMusicServer)
    expect(server).toMatchObject([
      { group: "connections", section: "Your music server", name: "Connect a server" },
      { group: "connections", section: "Cloud storage", name: "Connect cloud storage" },
    ])
    const { findSettings } = await import("../setting")
    expect(findSettings(server, "navidrome", () => "Connections")).toHaveLength(1)
    expect(findSettings(server, "jellyfin", () => "Connections")).toHaveLength(1)
  })

  it("find the sleep timer, which is in the queue panel", async () => {
    const playback = await rows(async () => (await import("../groups/usePlayback")).usePlayback)
    const { findSettings } = await import("../setting")
    expect(findSettings(playback, "sleep timer", () => "Playback").map((s) => s.id)).toEqual(["sleep"])
  })

  it("let the aurora and where it is be chosen apart, Ribbons above lists to begin with", async () => {
    const look = await rows(async () => (await import("../groups/useLook")).useLook)
    expect(look.slice(1, 3)).toMatchObject([
      { id: "aurora", name: "Aurora", line: "Long, clear ribbons of light." },
      { id: "sky", name: "Aurora behind lists", line: "It goes on behind your lists, over still water." },
    ])
    expect(look.slice(1, 3).map((s) => s.reset)).toEqual([undefined, undefined])
  })

  it("show each heading of Look and motion once: the sky, the song page, lists", async () => {
    const look = await rows(async () => (await import("../groups/useLook")).useLook)
    const headings = look.map((s) => s.section).filter((section, i) => section !== look[i - 1]?.section)
    expect(headings).toEqual(["The sky", "The song page", "Lists"])
  })

  it("end App with About Aurora, in the open and not under More", async () => {
    const app = await rows(async () => {
      const { useApp } = await import("../groups/useApp")
      return () => useApp().settings
    })
    const about = app.filter((s) => s.section === "About Aurora")
    expect(about.map((s) => s.id)).toEqual(["about", "new", "data", "details"])
    expect(about.every((s) => s.end && !s.more)).toBe(true)
  })

  it("say in plain words how the check for updates went", async () => {
    const { useUpdateStore } = await import("@/stores/updateStore")
    const { useApp } = await import("../groups/useApp")
    const row = () => {
      let update!: Setting
      function Probe() {
        update = useApp().settings.find((s) => s.id === "update")!
        return null
      }
      renderToStaticMarkup(<Probe />)
      return renderToStaticMarkup(<>{update.line}|{update.control}</>).replaceAll("&#x27;", "'")
    }
    expect(row()).toMatch(/^Aurora also checks when it starts\.\|.*Check now/)
    // a render on the server reads what a store began with
    const began = useUpdateStore.getInitialState()
    began.lookFailed = true
    expect(row()).toMatch(/^Couldn't check for updates\.\|.*Check again/)
    began.lookFailed = false
  })

  it("open a Help link in the system's browser, and in a tab where there is no shell", async () => {
    const app = await rows(async () => {
      const { useApp } = await import("../groups/useApp")
      return () => useApp().settings
    })
    const open = vi.fn()
    vi.stubGlobal("open", open)
    const link = "https://github.com/prajithmalepati/Aurora/issues/new"
    openUrl.mockResolvedValue(undefined)
    app.find((s) => s.id === "report")!.press!()
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith(link))
    expect(open).not.toHaveBeenCalled()
    openUrl.mockRejectedValue(new Error("no shell"))
    app.find((s) => s.id === "report")!.press!()
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(link, "_blank", "noopener"))
  })
})
