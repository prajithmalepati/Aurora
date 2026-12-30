import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { Addon, Playlist } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const { PlaylistItem } = await import("../PlaylistItem")
const { useAddonStore } = await import("@/stores/addonStore")

const list = { id: 3, name: "Films", song_count: 0, waiting_count: 60 } as Playlist
const drawn = () => renderToStaticMarkup(<PlaylistItem playlist={list} isActive={false} onSelect={() => {}} />)

it("counts and plays the songs a playlist waits for while YouTube plays them", () => {
  expect(drawn()).toContain("0 songs")
  expect(drawn()).not.toContain("Play Films")
  // a server render reads the state a store began with
  Object.assign(useAddonStore.getInitialState(), { addons: [{ id: "yt", built_in: true, enabled: true, ready: true } as Addon] })
  expect(drawn()).toContain("60 songs")
  expect(drawn()).toContain("Play Films")
})
