import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { Server } from "@/types"

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
vi.stubGlobal("window", globalThis)

const server: Server = {
  id: 1, kind: "webdav", name: "Cloud", base_url: "https://dav.example.test", second_url: null, username: "demo", added_at: "", last_sync_at: "2026-01-01T00:00:00Z",
  last_error: null, song_count: 950, present_count: 900, look_every: null, held_back: 0, syncing: false, sign_in_again: false,
}

async function drawn(over: Partial<Server>) {
  const { ServerRow } = await import("../ServerRows")
  const html = renderToStaticMarkup(<ServerRow server={{ ...server, ...over }} />)
  return { html, text: html.replace(/<[^>]*>/g, "|") }
}

describe("a server's row", () => {
  it("says how many songs were held back and offers both ways out", async () => {
    const { text } = await drawn({ held_back: 312 })
    expect(text).toContain("312 of 900 songs were not there at the last look. Aurora has kept them.")
    expect(text).toContain("|Look again|")
    expect(text).toContain("|Mark as unavailable|")
    expect(text).not.toContain("|Look now|")
  })

  it("counts the songs that are there, and says how many are no longer there", async () => {
    expect((await drawn({ song_count: 2, present_count: 1 })).text).toContain("1 song, 1 no longer there, read ")
    expect((await drawn({ song_count: 900 })).text).toContain("900 songs, read ")
  })

  it("says nothing of it otherwise", async () => {
    const { text } = await drawn({})
    expect(text).not.toContain("kept them")
    expect(text).toContain("|Look now|")
  })

  it("offers a second address for a music server, not for cloud storage", async () => {
    expect((await drawn({})).text).not.toContain("econd address")
    expect((await drawn({ kind: "navidrome" })).text).toContain("|Add a second address|")
    const { text } = await drawn({ kind: "jellyfin", second_url: "https://music.example.test" })
    expect(text).toContain("Jellyfin · 900 songs")
    expect(text).toContain("|Change second address|")
    expect(text).toContain("|https://music.example.test|")
    expect((await drawn({ kind: "jellyfin", sign_in_again: true })).text).not.toContain("econd address")
  })

  it("shows how often it is looked at, every hour if nothing was chosen", async () => {
    const chosen = async (look_every: number | null) => /checked=""[^>]*\/><span>([^<]*)/.exec((await drawn({ look_every })).html)?.[1]
    expect(await chosen(null)).toBe("Every hour")
    expect(await chosen(15)).toBe("Every 15 minutes")
    expect(await chosen(0)).toBe("Only when I ask")
  })
})
