import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { PlaylistItem } from "@/components/playlists/PlaylistItem"
import { SmartPlaylistItem } from "@/components/smart-playlists/SmartPlaylistItem"
import type { Playlist, SmartPlaylistDefinition } from "@/types"
import { entry, scrollToShow } from "../sidebarEntry"

// the rows know the player, which reads the volume as it is loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null }))

const playlist = { id: 1, name: "Evenings", emoji: null, song_count: 2 } as unknown as Playlist
const sp = { id: 1, name: "Loud nights", emoji: null } as unknown as SmartPlaylistDefinition

const rows = (active: boolean) => [
  renderToStaticMarkup(<PlaylistItem playlist={playlist} isActive={active} onSelect={() => {}} />),
  renderToStaticMarkup(<SmartPlaylistItem sp={sp} isActive={active} onSelect={() => {}} />),
]

describe("the chosen entry of the side bar", () => {
  it("has one mark, on playlists as on smart playlists", () => {
    for (const html of rows(true)) {
      expect(html).toContain(entry(true).replaceAll("&", "&amp;"))
      expect(html).toContain('aria-current="page"')
    }
  })
  it("is on no other entry", () => {
    for (const html of rows(false)) {
      expect(html).not.toContain("aria-current")
      expect(html).not.toContain("bg-[var(--fill-2)]")
    }
  })
})

describe("scrollToShow", () => {
  const box = { top: 100, bottom: 400 }
  it("leaves what is in view where it is", () => expect(scrollToShow(box, { top: 120, bottom: 160 })).toBe(0))
  it("goes to the nearest edge", () => {
    expect(scrollToShow(box, { top: 60, bottom: 100 })).toBe(-40)
    expect(scrollToShow(box, { top: 420, bottom: 460 })).toBe(60)
  })
})
