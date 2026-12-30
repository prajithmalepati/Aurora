import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SmartPlaylistItem } from "../SmartPlaylistItem"
import type { SmartPlaylistDefinition } from "@/types"

// the row knows the player, which reads the volume as it is loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null }))

const sp = { id: 1, name: "Loud nights", emoji: null } as unknown as SmartPlaylistDefinition

describe("SmartPlaylistItem", () => {
  it("keeps the row and its menu as neighbours: no button inside a button", () => {
    const html = renderToStaticMarkup(
      <SmartPlaylistItem sp={sp} isActive={false} onSelect={() => {}} />,
    )
    const tags = html.match(/<\/?button\b/g) ?? []
    let open = 0
    let deepest = 0
    for (const tag of tags) deepest = Math.max(deepest, (open += tag === "<button" ? 1 : -1))
    // the row, its Play button and its menu
    expect(tags.length).toBe(6)
    expect(deepest).toBe(1)
  })
})
