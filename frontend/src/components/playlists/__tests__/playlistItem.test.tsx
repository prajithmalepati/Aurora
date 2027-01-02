import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { Playlist } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const { PlaylistItem } = await import("../PlaylistItem")

const list = { id: 3, name: "Films", song_count: 0, waiting_count: 60 } as Playlist
const drawn = (more: Partial<Playlist> = {}) => renderToStaticMarkup(<PlaylistItem playlist={{ ...list, ...more }} isActive={false} onSelect={() => {}} />)

it("counts and plays the songs of a playlist, not the lines that wait for one", () => {
  expect(drawn()).toContain("0 songs")
  expect(drawn()).not.toContain("Play Films")
  expect(drawn({ song_count: 60, waiting_count: 2 })).toContain("60 songs")
  expect(drawn({ song_count: 60 })).toContain("Play Films")
})
