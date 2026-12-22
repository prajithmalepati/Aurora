import { beforeAll, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import type { Setting } from "../setting"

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
    expect(lyrics).toMatchObject([{ group: "connections", section: "Lyrics", name: "Look up lyrics online" }])
    const { findSettings } = await import("../setting")
    for (const word of ["lyrics", "words"]) expect(findSettings(lyrics, word, () => "Connections")).toHaveLength(1)
  })

  it("show each heading of Look and motion once: the sky, the song page, lists", async () => {
    const look = await rows(async () => (await import("../groups/useLook")).useLook)
    const headings = look.map((s) => s.section).filter((section, i) => section !== look[i - 1]?.section)
    expect(headings).toEqual(["The sky", "The song page", "Lists"])
  })
})
