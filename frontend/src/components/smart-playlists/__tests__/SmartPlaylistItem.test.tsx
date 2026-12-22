import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SmartPlaylistItem } from "../SmartPlaylistItem"
import type { SmartPlaylistDefinition } from "@/types"

const sp = { id: 1, name: "Loud nights", emoji: null } as unknown as SmartPlaylistDefinition

describe("SmartPlaylistItem", () => {
  it("keeps the row and its menu as neighbours: no button inside a button", () => {
    const html = renderToStaticMarkup(
      <SmartPlaylistItem sp={sp} isActive={false} onSelect={() => {}} onEditInMix={() => {}} onRename={() => {}} />,
    )
    const tags = html.match(/<\/?button\b/g) ?? []
    let open = 0
    let deepest = 0
    for (const tag of tags) deepest = Math.max(deepest, (open += tag === "<button" ? 1 : -1))
    expect(tags.length).toBe(4)
    expect(deepest).toBe(1)
  })
})
